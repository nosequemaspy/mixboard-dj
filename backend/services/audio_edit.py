import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from sqlalchemy.orm import Session

from config import EDITS_DIR, STEMS_DIR, SONGS_DIR, STORAGE_DIR
from models.song import Song
from models.stem import Stem


def sanitize_filename(name: str) -> str:
    """Remove characters that are invalid in filenames."""
    safe = re.sub(r'[<>:"/\\|?*]', '', name).strip()
    safe = safe[:200] if len(safe) > 200 else safe
    return safe or "edit"


def get_absolute_path(relative_path: str) -> Path:
    p = Path(relative_path)
    if p.is_absolute():
        return p
    resolved = (STORAGE_DIR.parent / p).resolve()
    # Ensure the path stays within the project directory
    if not str(resolved).startswith(str(STORAGE_DIR.parent.resolve())):
        raise ValueError("Invalid file path")
    return resolved


def get_duration_ffprobe(file_path: Path) -> float:
    """Get audio duration in seconds using ffprobe (no memory usage)."""
    result = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", str(file_path)],
        capture_output=True, text=True, timeout=30,
    )
    if result.returncode != 0:
        raise ValueError(f"ffprobe failed: {result.stderr}")
    info = json.loads(result.stdout)
    return float(info["format"]["duration"])


def run_ffmpeg(cmd: list[str]):
    """Run an ffmpeg command and raise on failure."""
    # Insert -nostdin after 'ffmpeg' to prevent stdin blocking
    if cmd and cmd[0] == "ffmpeg" and "-nostdin" not in cmd:
        cmd = [cmd[0], "-nostdin"] + cmd[1:]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if result.returncode != 0:
        raise ValueError(f"ffmpeg failed: {result.stderr[:500]}")


def _replace_original(song: Song, tmp_output: str, db: Session):
    """Replace the original song file with the edited version and update the DB record."""
    original_path = get_absolute_path(song.file_path)
    new_duration = get_duration_ffprobe(Path(tmp_output))

    # Replace original file (shutil.move handles cross-device moves)
    shutil.move(tmp_output, str(original_path))

    # Update song record
    song.duration_seconds = new_duration
    song.waveform_peaks = None
    db.commit()
    db.refresh(song)


def trim_audio(db: Session, song_id: int, name: str, start_seconds: float, end_seconds: float) -> Song:
    song = db.query(Song).filter(Song.id == song_id).first()
    if not song:
        raise ValueError(f"Song {song_id} not found")

    if start_seconds < 0 or end_seconds <= start_seconds:
        raise ValueError("Invalid trim range: start must be >= 0 and end must be > start")

    input_path = get_absolute_path(song.file_path)
    fd, tmp_output = tempfile.mkstemp(suffix=".mp3")
    os.close(fd)

    try:
        run_ffmpeg([
            "ffmpeg", "-y",
            "-i", str(input_path),
            "-ss", str(start_seconds),
            "-to", str(end_seconds),
            "-c:a", "libmp3lame", "-b:a", "320k",
            tmp_output,
        ])
        _replace_original(song, tmp_output, db)
    except Exception:
        if os.path.exists(tmp_output):
            os.unlink(tmp_output)
        raise

    return song


def cut_sections(db: Session, song_id: int, name: str, sections: list[dict]) -> Song:
    song = db.query(Song).filter(Song.id == song_id).first()
    if not song:
        raise ValueError(f"Song {song_id} not found")

    for section in sections:
        if section.get("start", 0) < 0 or section.get("end", 0) <= section.get("start", 0):
            raise ValueError("Invalid section: start must be >= 0 and end must be > start")

    input_path = get_absolute_path(song.file_path)
    total_duration = song.duration_seconds or get_duration_ffprobe(input_path)

    # Calculate keep sections (complement of cut sections)
    sorted_sections = sorted(sections, key=lambda s: s["start"])
    keep = []
    cursor = 0.0
    for s in sorted_sections:
        if s["start"] > cursor:
            keep.append((cursor, s["start"]))
        cursor = max(cursor, s["end"])
    if cursor < total_duration:
        keep.append((cursor, total_duration))

    if not keep:
        raise ValueError("Cut sections produce empty audio")

    # Build ffmpeg filter: atrim each keep segment, then concat
    filter_parts = []
    for i, (start, end) in enumerate(keep):
        filter_parts.append(f"[0:a]atrim=start={start}:end={end},asetpts=PTS-STARTPTS[a{i}]")
    concat_inputs = "".join(f"[a{i}]" for i in range(len(keep)))
    filter_parts.append(f"{concat_inputs}concat=n={len(keep)}:v=0:a=1[out]")
    filter_complex = ";".join(filter_parts)

    fd, tmp_output = tempfile.mkstemp(suffix=".mp3")
    os.close(fd)

    try:
        run_ffmpeg([
            "ffmpeg", "-y",
            "-i", str(input_path),
            "-filter_complex", filter_complex,
            "-map", "[out]",
            "-c:a", "libmp3lame", "-b:a", "320k",
            tmp_output,
        ])
        _replace_original(song, tmp_output, db)
    except Exception:
        if os.path.exists(tmp_output):
            os.unlink(tmp_output)
        raise

    return song


def process_song_for_export(
    file_path: Path,
    start_time: float | None,
    end_time: float | None,
    mute_sections: list[dict] | None,
    instrumental_path: Path | None = None,
) -> Path | None:
    """Apply trim + mute for export, returning a temp file path. Returns None if no edits needed."""
    has_trim = start_time is not None or end_time is not None
    has_mute = bool(mute_sections) and instrumental_path is not None

    if not has_trim and not has_mute:
        return None

    total_duration = get_duration_ffprobe(file_path)
    actual_start = start_time or 0.0
    actual_end = end_time or total_duration

    if not has_mute:
        # Simple trim only
        fd, tmp_output = tempfile.mkstemp(suffix=".mp3")
        os.close(fd)
        try:
            run_ffmpeg([
                "ffmpeg", "-y",
                "-i", str(file_path),
                "-ss", str(actual_start),
                "-to", str(actual_end),
                "-c:a", "libmp3lame", "-b:a", "320k",
                tmp_output,
            ])
            return Path(tmp_output)
        except Exception:
            if os.path.exists(tmp_output):
                os.unlink(tmp_output)
            raise

    # Has mute sections (possibly with trim too)
    # Adjust mute section times relative to the trim window
    sorted_sections = sorted(mute_sections, key=lambda s: s["start"])
    segments = []
    cursor = actual_start
    for s in sorted_sections:
        sec_start = max(cursor, s["start"])
        sec_end = min(s["end"], actual_end)
        if sec_start >= actual_end:
            break
        if sec_end <= sec_start:
            continue
        if sec_start > cursor:
            # Original audio segment
            segments.append((0, cursor, sec_start))
        # Instrumental (muted) segment
        segments.append((1, sec_start, sec_end))
        cursor = max(cursor, sec_end)
    if cursor < actual_end:
        segments.append((0, cursor, actual_end))

    if not segments:
        return None

    filter_parts = []
    for i, (input_idx, seg_start, seg_end) in enumerate(segments):
        filter_parts.append(
            f"[{input_idx}:a]atrim=start={seg_start}:end={seg_end},asetpts=PTS-STARTPTS[s{i}]"
        )
    concat_inputs = "".join(f"[s{i}]" for i in range(len(segments)))
    filter_parts.append(f"{concat_inputs}concat=n={len(segments)}:v=0:a=1[out]")
    filter_complex = ";".join(filter_parts)

    fd, tmp_output = tempfile.mkstemp(suffix=".mp3")
    os.close(fd)
    try:
        run_ffmpeg([
            "ffmpeg", "-y",
            "-i", str(file_path),
            "-i", str(instrumental_path),
            "-filter_complex", filter_complex,
            "-map", "[out]",
            "-c:a", "libmp3lame", "-b:a", "320k",
            tmp_output,
        ])
        return Path(tmp_output)
    except Exception:
        if os.path.exists(tmp_output):
            os.unlink(tmp_output)
        raise


def vocal_mute_sections(db: Session, song_id: int, name: str, sections: list[dict]) -> Song:
    song = db.query(Song).filter(Song.id == song_id).first()
    if not song:
        raise ValueError(f"Song {song_id} not found")
    if song.stems_status != "ready":
        raise ValueError("Stems not ready for this song")

    for section in sections:
        if section.get("start", 0) < 0 or section.get("end", 0) <= section.get("start", 0):
            raise ValueError("Invalid section: start must be >= 0 and end must be > start")

    input_path = get_absolute_path(song.file_path)
    total_duration = song.duration_seconds or get_duration_ffprobe(input_path)

    instrumental_stem = db.query(Stem).filter(
        Stem.song_id == song_id, Stem.stem_type == "instrumental"
    ).first()
    if not instrumental_stem:
        raise ValueError("Instrumental stem not found")
    instrumental_path = get_absolute_path(instrumental_stem.file_path)

    # Build segments: original for non-muted parts, instrumental for muted parts
    sorted_sections = sorted(sections, key=lambda s: s["start"])
    segments = []
    cursor = 0.0
    for s in sorted_sections:
        start = max(cursor, s["start"])
        end = s["end"]
        if start > cursor:
            segments.append((0, cursor, start))
        if end > start:
            segments.append((1, start, end))
        cursor = max(cursor, end)
    if cursor < total_duration:
        segments.append((0, cursor, total_duration))

    if not segments:
        raise ValueError("Mute sections produce empty audio")

    # Build ffmpeg filter_complex
    filter_parts = []
    for i, (input_idx, start, end) in enumerate(segments):
        filter_parts.append(f"[{input_idx}:a]atrim=start={start}:end={end},asetpts=PTS-STARTPTS[s{i}]")
    concat_inputs = "".join(f"[s{i}]" for i in range(len(segments)))
    filter_parts.append(f"{concat_inputs}concat=n={len(segments)}:v=0:a=1[out]")
    filter_complex = ";".join(filter_parts)

    fd, tmp_output = tempfile.mkstemp(suffix=".mp3")
    os.close(fd)

    try:
        run_ffmpeg([
            "ffmpeg", "-y",
            "-i", str(input_path),
            "-i", str(instrumental_path),
            "-filter_complex", filter_complex,
            "-map", "[out]",
            "-c:a", "libmp3lame", "-b:a", "320k",
            tmp_output,
        ])
        _replace_original(song, tmp_output, db)
    except Exception:
        if os.path.exists(tmp_output):
            os.unlink(tmp_output)
        raise

    return song
