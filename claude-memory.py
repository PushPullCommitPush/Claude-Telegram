"""
Claude Session Memory - SQLite-backed conversation storage

Stores conversation history for Claude CLI sessions, enabling multi-turn
conversations across stateless invocations.
"""
from __future__ import annotations

import sqlite3
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from contextlib import contextmanager

DEFAULT_DB = Path(__file__).parent / "data" / "sessions.db"


class SessionStore:
    def __init__(self, db_path: Optional[Path] = None):
        self.db_path = db_path or DEFAULT_DB
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    @contextmanager
    def _conn(self):
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()

    def _init_db(self):
        with self._conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS sessions (
                    id TEXT PRIMARY KEY,
                    name TEXT,
                    model TEXT,
                    messages TEXT DEFAULT '[]',
                    created_at TEXT,
                    updated_at TEXT
                )
                """
            )
            conn.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_sessions_updated
                ON sessions(updated_at DESC)
                """
            )
            conn.execute(
                """
                CREATE INDEX IF NOT EXISTS idx_sessions_name
                ON sessions(name)
                """
            )

    def create(self, name: Optional[str] = None, model: Optional[str] = None) -> str:
        session_id = str(uuid.uuid4())[:8]
        now = datetime.now(timezone.utc).isoformat()
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO sessions (id, name, model, messages, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (session_id, name, model, "[]", now, now),
            )
        return session_id

    def load(self, session_id: str) -> list[dict]:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT messages FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
        if row:
            return json.loads(row["messages"])
        return []

    def append(self, session_id: str, role: str, content: str) -> bool:
        messages = self.load(session_id)
        if messages is None:
            return False
        messages.append({"role": role, "content": content})
        now = datetime.now(timezone.utc).isoformat()
        with self._conn() as conn:
            conn.execute(
                "UPDATE sessions SET messages = ?, updated_at = ? WHERE id = ?",
                (json.dumps(messages), now, session_id),
            )
        return True

    def get(self, session_id: str) -> Optional[dict]:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
        if row:
            messages = json.loads(row["messages"])
            return {
                "id": row["id"],
                "name": row["name"],
                "model": row["model"],
                "messages": messages,
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
                "message_count": len(messages),
            }
        return None

    def list(self, limit: int = 20) -> list[dict]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT id, name, model, messages, created_at, updated_at FROM sessions ORDER BY updated_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [
            {
                "id": row["id"],
                "name": row["name"],
                "model": row["model"],
                "message_count": len(json.loads(row["messages"])),
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
            }
            for row in rows
        ]

    def delete(self, session_id: str) -> bool:
        with self._conn() as conn:
            cursor = conn.execute(
                "DELETE FROM sessions WHERE id = ?",
                (session_id,),
            )
        return cursor.rowcount > 0

    def clear_old(self, days: int = 7) -> int:
        cutoff = datetime.utcnow()
        from datetime import timedelta

        cutoff = (cutoff - timedelta(days=days)).isoformat()
        with self._conn() as conn:
            cursor = conn.execute(
                "DELETE FROM sessions WHERE updated_at < ?",
                (cutoff,),
            )
        return cursor.rowcount

    def search(self, query: str, limit: int = 10) -> list[dict]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT id, name, model, messages, created_at, updated_at FROM sessions WHERE name LIKE ? OR messages LIKE ? ORDER BY updated_at DESC LIMIT ?",
                (f"%{query}%", f"%{query}%", limit),
            ).fetchall()
        return [
            {
                "id": row["id"],
                "name": row["name"],
                "model": row["model"],
                "message_count": len(json.loads(row["messages"])),
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
            }
            for row in rows
        ]


_default_store = None


def get_store() -> SessionStore:
    global _default_store
    if _default_store is None:
        _default_store = SessionStore()
    return _default_store


def create(name: Optional[str] = None, model: Optional[str] = None) -> str:
    return get_store().create(name, model)


def load(session_id: str) -> list[dict]:
    return get_store().load(session_id)


def append(session_id: str, role: str, content: str) -> bool:
    return get_store().append(session_id, role, content)


def get(session_id: str) -> Optional[dict]:
    return get_store().get(session_id)


def list_sessions(limit: int = 20) -> list[dict]:
    return get_store().list(limit)


def delete(session_id: str) -> bool:
    return get_store().delete(session_id)


if __name__ == "__main__":
    store = SessionStore()
    sid = store.create("test-session", "claude")
    store.append(sid, "user", "Hello")
    store.append(sid, "assistant", "Hi")
    print(store.get(sid))
    store.delete(sid)
