import asyncio
import shutil
import tempfile
import zipfile
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from config import SONGS_DIR, STEMS_DIR, EDITS_DIR

# Limit concurrent audio streams to prevent OOM on 256MB instances
_audio_stream_semaphore = asyncio.Semaphore(3)


async def semaphore_guarded_response(semaphore: asyncio.Semaphore, response: StreamingResponse) -> StreamingResponse:
    """Wrap a StreamingResponse so the semaphore is released when streaming ends, even on client disconnect."""
    await semaphore.acquire()
    original = response.body_iterator

    async def guarded():
        try:
            if hasattr(original, '__aiter__'):
                async for chunk in original:
                    yield chunk
            else:
                for chunk in original:
                    yield chunk
        finally:
            semaphore.release()

    response.body_iterator = guarded()
    return response
from database import get_db, SessionLocal
from websocket.manager import ws_manager
from models.song import Song
from models.stem import Stem
from models.edit import EditedSong
from models.session import SessionItem, SessionFolder, Session as SessionModel
from schemas.edit import EditRequest, EditedSongResponse
from services.audio_edit import trim_audio, cut_sections, vocal_mute_sections, process_song_for_export, get_absolute_path


class ExportRequest(BaseModel):
    song_ids: list[int]


class ExportSessionRequest(BaseModel):
    session_id: int
    folder_ids: list[int] | None = None

router = APIRouter(prefix="/api/audio", tags=["audio"])


def resolve_path(relative_path: str) -> Path:
    p = Path(relative_path)
    if p.is_absolute():
        return p
    return SONGS_DIR.parent.parent / p


def range_file_response(file_path: Path, request: Request):
    """Serve file with HTTP Range support for seeking."""
    file_size = file_path.stat().st_size
    range_header = request.headers.get("range")

    content_type = "audio/mpeg"
    ext = file_path.suffix.lower()
    if ext == ".wav":
        content_type = "audio/wav"
    elif ext == ".flac":
        content_type = "audio/flac"
    elif ext == ".ogg":
        content_type = "audio/ogg"
    elif ext in (".m4a", ".aac"):
        content_type = "audio/mp4"
    elif ext == ".webm":
        content_type = "audio/webm"
    elif ext == ".opus":
        content_type = "audio/ogg"

    if range_header:
        range_val = range_header.strip().split("=")[-1]
        start_str, end_str = range_val.split("-")
        start = int(start_str)
        end = int(end_str) if end_str else file_size - 1
        content_length = end - start + 1

        def iterfile():
            with open(file_path, "rb") as f:
                f.seek(start)
                remaining = content_length
                while remaining > 0:
                    chunk = f.read(min(8192, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    yield chunk

        return StreamingResponse(
            iterfile(),
            status_code=206,
            media_type=content_type,
            headers={
                "Content-Range": f"bytes {start}-{end}/{file_size}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(content_length),
                "Cache-Control": "no-store",
            },
        )

    # Stream file in chunks to avoid loading entire file into memory (OOM prevention)
    def iterfile():
        with open(file_path, "rb") as f:
            while chunk := f.read(8192):
                yield chunk

    return StreamingResponse(
        iterfile(),
        media_type=content_type,
        headers={
            "Accept-Ranges": "bytes",
            "Content-Length": str(file_size),
            "Cache-Control": "no-store",
        },
    )


@router.get("/stream/{song_id}")
async def stream_song(song_id: int, request: Request, db: Session = Depends(get_db)):
    song = db.query(Song).filter(Song.id == song_id).first()
    if not song:
        raise HTTPException(status_code=404, detail="Song not found")
    file_path = resolve_path(song.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    response = range_file_response(file_path, request)
    return await semaphore_guarded_response(_audio_stream_semaphore, response)


@router.get("/download/{song_id}")
def download_song(song_id: int, db: Session = Depends(get_db)):
    song = db.query(Song).filter(Song.id == song_id).first()
    if not song:
        raise HTTPException(status_code=404, detail="Song not found")
    file_path = resolve_path(song.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    filename = f"{song.artist} - {song.title}{file_path.suffix}"
    return FileResponse(file_path, filename=filename)


@router.get("/stem/{stem_id}")
async def stream_stem(stem_id: int, request: Request, db: Session = Depends(get_db)):
    stem = db.query(Stem).filter(Stem.id == stem_id).first()
    if not stem:
        raise HTTPException(status_code=404, detail="Stem not found")
    file_path = resolve_path(stem.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    response = range_file_response(file_path, request)
    return await semaphore_guarded_response(_audio_stream_semaphore, response)


@router.get("/stem-by-type/{song_id}/{stem_type}")
async def stream_stem_by_type(song_id: int, stem_type: str, request: Request, db: Session = Depends(get_db)):
    stem = db.query(Stem).filter(Stem.song_id == song_id, Stem.stem_type == stem_type).first()
    if not stem:
        raise HTTPException(status_code=404, detail="Stem not found")
    file_path = resolve_path(stem.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    response = range_file_response(file_path, request)
    return await semaphore_guarded_response(_audio_stream_semaphore, response)


@router.get("/edit/{edit_id}")
async def stream_edit(edit_id: int, request: Request, db: Session = Depends(get_db)):
    edited = db.query(EditedSong).filter(EditedSong.id == edit_id).first()
    if not edited:
        raise HTTPException(status_code=404, detail="Edited song not found")
    file_path = resolve_path(edited.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    response = range_file_response(file_path, request)
    return await semaphore_guarded_response(_audio_stream_semaphore, response)


@router.get("/edits/{song_id}", response_model=list[EditedSongResponse])
def list_edits(song_id: int, db: Session = Depends(get_db)):
    edits = db.query(EditedSong).filter(EditedSong.original_song_id == song_id).all()
    return edits


def _run_edit_in_own_session(edit_type: str, song_id: int, name: str, params: dict):
    """Run audio edit with its own DB session (safe for background threads)."""
    db = SessionLocal()
    try:
        if edit_type == "trim":
            trim_audio(db, song_id, name, params["start_seconds"], params["end_seconds"])
        elif edit_type == "cut_section":
            cut_sections(db, song_id, name, params["sections"])
        elif edit_type == "vocal_mute_section":
            vocal_mute_sections(db, song_id, name, params["sections"])
        else:
            raise ValueError(f"Unknown edit type: {edit_type}")
    finally:
        db.close()


@router.post("/edit")
async def create_edit(data: EditRequest):
    try:
        if data.edit_type not in ("trim", "cut_section", "vocal_mute_section"):
            raise HTTPException(status_code=400, detail=f"Unknown edit type: {data.edit_type}")
        await asyncio.wait_for(
            asyncio.to_thread(_run_edit_in_own_session, data.edit_type, data.song_id, data.name, data.params),
            timeout=180,
        )
        await ws_manager.broadcast("song_updated", {"song_id": data.song_id})
        return {"ok": True}
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al procesar: {str(e)}")


@router.delete("/edit/{edit_id}")
def delete_edit(edit_id: int, db: Session = Depends(get_db)):
    edited = db.query(EditedSong).filter(EditedSong.id == edit_id).first()
    if not edited:
        raise HTTPException(status_code=404, detail="Edited song not found")
    file_path = resolve_path(edited.file_path)
    if file_path.exists():
        file_path.unlink()
    db.delete(edited)
    db.commit()
    return {"ok": True}


@router.post("/export")
def export_songs(data: ExportRequest, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    if not data.song_ids:
        raise HTTPException(status_code=400, detail="No songs selected")

    songs = db.query(Song).filter(Song.id.in_(data.song_ids)).all()
    if not songs:
        raise HTTPException(status_code=404, detail="No songs found")

    tmp_dir = tempfile.mkdtemp()
    zip_path = Path(tmp_dir) / "songs.zip"

    try:
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for song in songs:
                file_path = resolve_path(song.file_path)
                if not file_path.exists():
                    continue
                arcname = f"{song.artist} - {song.title}{file_path.suffix}"
                zf.write(file_path, arcname)
    except Exception as e:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Error creating zip: {str(e)}")

    background_tasks.add_task(shutil.rmtree, tmp_dir, True)
    return FileResponse(zip_path, filename="songs.zip", media_type="application/zip")


@router.post("/export-session")
def export_session(data: ExportSessionRequest, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    import json as _json

    session = db.query(SessionModel).filter(SessionModel.id == data.session_id).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    items = (
        db.query(SessionItem)
        .filter(SessionItem.session_id == data.session_id, SessionItem.song_id.isnot(None), SessionItem.separator_text.is_(None))
        .all()
    )

    # Filter by folder_ids if provided
    if data.folder_ids:
        folder_set = set(data.folder_ids)
        filtered = []
        for item in items:
            try:
                item_folders = _json.loads(item.folder_ids) if item.folder_ids else []
            except (ValueError, TypeError):
                item_folders = []
            if folder_set.intersection(item_folders):
                filtered.append(item)
        items = filtered

    if not items:
        raise HTTPException(status_code=404, detail="No songs found in session")

    # Preload songs
    song_ids = [item.song_id for item in items]
    songs_map = {s.id: s for s in db.query(Song).filter(Song.id.in_(song_ids)).all()}

    # Look up instrumental stems for songs that have mute_sections
    stem_map: dict[int, Path | None] = {}

    tmp_dir = tempfile.mkdtemp()
    temp_files: list[str] = []

    # Build zip filename
    zip_name = session.name or "session"
    if data.folder_ids and len(data.folder_ids) == 1:
        folder = db.query(SessionFolder).filter(SessionFolder.id == data.folder_ids[0]).first()
        if folder:
            zip_name = f"{session.name} - {folder.name}"
    # Sanitize
    zip_name = "".join(c for c in zip_name if c not in '<>:"/\\|?*')
    zip_path = Path(tmp_dir) / f"{zip_name}.zip"

    try:
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            seen_names: dict[str, int] = {}
            for item in items:
                song = songs_map.get(item.song_id)
                if not song:
                    continue
                file_path = resolve_path(song.file_path)
                if not file_path.exists():
                    continue

                # Parse mute_sections
                mute_sections = None
                if item.mute_sections:
                    try:
                        mute_sections = _json.loads(item.mute_sections)
                    except (ValueError, TypeError):
                        mute_sections = None

                # Get instrumental stem path if needed
                instrumental_path = None
                if mute_sections:
                    if song.id not in stem_map:
                        stem = db.query(Stem).filter(
                            Stem.song_id == song.id, Stem.stem_type == "instrumental"
                        ).first()
                        stem_map[song.id] = get_absolute_path(stem.file_path) if stem else None
                    instrumental_path = stem_map[song.id]

                # Process with trim + mute
                processed = process_song_for_export(
                    file_path,
                    item.start_time,
                    item.end_time,
                    mute_sections,
                    instrumental_path,
                )

                source_path = processed or file_path
                if processed:
                    temp_files.append(str(processed))

                arcname = f"{song.artist} - {song.title}.mp3"
                # Deduplicate names
                if arcname in seen_names:
                    seen_names[arcname] += 1
                    base = f"{song.artist} - {song.title}"
                    arcname = f"{base} ({seen_names[arcname]}).mp3"
                else:
                    seen_names[arcname] = 1

                zf.write(source_path, arcname)
    except Exception as e:
        # Clean up temp files
        for tf in temp_files:
            try:
                Path(tf).unlink(missing_ok=True)
            except OSError:
                pass
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Error creating zip: {str(e)}")

    def cleanup():
        for tf in temp_files:
            try:
                Path(tf).unlink(missing_ok=True)
            except OSError:
                pass
        shutil.rmtree(tmp_dir, ignore_errors=True)

    background_tasks.add_task(cleanup)
    return FileResponse(zip_path, filename=f"{zip_name}.zip", media_type="application/zip")
