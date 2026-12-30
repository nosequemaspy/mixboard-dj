from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker, DeclarativeBase

from config import DATABASE_URL

# SQLite needs check_same_thread; PostgreSQL needs pool config
if DATABASE_URL.startswith("sqlite"):
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
    # Enable foreign key enforcement so CASCADE deletes work in SQLite
    @event.listens_for(engine, "connect")
    def _set_sqlite_pragma(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA busy_timeout=5000")
        cursor.close()
else:
    engine = create_engine(DATABASE_URL, pool_size=5, max_overflow=10, pool_pre_ping=True)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _migrate(engine_):
    """Add new columns to existing tables (safe for both SQLite and PostgreSQL)."""
    from sqlalchemy import text, inspect
    try:
        insp = inspect(engine_)
        with engine_.connect() as conn:
            if "session_items" in insp.get_table_names():
                cols = [c["name"] for c in insp.get_columns("session_items")]
                # Add separator_text to session_items if missing
                if "separator_text" not in cols:
                    conn.execute(text("ALTER TABLE session_items ADD COLUMN separator_text VARCHAR(500)"))
                # Add per-session playback settings columns
                for col_name, col_type in [
                    ("start_time", "FLOAT"),
                    ("end_time", "FLOAT"),
                    ("transition_duration", "FLOAT"),
                    ("transition_type", "VARCHAR(20)"),
                    ("playback_speed", "FLOAT"),
                    ("mute_sections", "TEXT"),
                    ("cut_sections", "TEXT"),
                ]:
                    if col_name not in cols:
                        conn.execute(text(f"ALTER TABLE session_items ADD COLUMN {col_name} {col_type}"))
                # Add folder_ids column and backfill from folder_id
                if "folder_ids" not in cols:
                    conn.execute(text("ALTER TABLE session_items ADD COLUMN folder_ids TEXT"))
                    conn.execute(text(
                        "UPDATE session_items SET folder_ids = "
                        "CASE WHEN folder_id IS NOT NULL THEN '[' || folder_id || ']' ELSE '[]' END"
                    ))
                conn.commit()
            # --- songs table migrations ---
            if "songs" in insp.get_table_names():
                cols = [c["name"] for c in insp.get_columns("songs")]
                for col_name, col_type in [
                    ("cut_sections", "TEXT"),
                ]:
                    if col_name not in cols:
                        conn.execute(text(f"ALTER TABLE songs ADD COLUMN {col_name} {col_type}"))
                conn.commit()
    except Exception:
        pass  # Column may already exist from a concurrent deploy


def init_db():
    from models import song, category, playlist, stem, edit, task, settings, session, playback_settings  # noqa: F401
    Base.metadata.create_all(bind=engine)
    _migrate(engine)
