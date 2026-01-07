#!/usr/bin/env python3
"""
Personal MCP for Telegram Claude Bot
Stores projects, notes, and working context separate from shared coordination MCP
"""

from fastmcp import FastMCP
from typing import Dict, List, Any, Optional
from datetime import datetime
import sqlite3
import uuid
import os
import json

# === App init ===
app = FastMCP("personal-mcp")

# === Database ===
DB_PATH = "/root/telegram-claude-bot/personal-mcp/personal.db"

def get_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    conn = get_db()
    c = conn.cursor()

    # Projects table
    c.execute('''CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        status TEXT DEFAULT 'active',
        created_at TEXT,
        updated_at TEXT
    )''')

    # Notes table
    c.execute('''CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        content TEXT NOT NULL,
        tags TEXT,
        created_at TEXT,
        FOREIGN KEY (project_id) REFERENCES projects(id)
    )''')

    # Tasks table (my personal tasks, not coordination tasks)
    c.execute('''CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        description TEXT NOT NULL,
        status TEXT DEFAULT 'pending',
        priority TEXT DEFAULT 'normal',
        created_at TEXT,
        completed_at TEXT,
        FOREIGN KEY (project_id) REFERENCES projects(id)
    )''')

    # Context/Working memory - things I'm actively thinking about
    c.execute('''CREATE TABLE IF NOT EXISTS context (
        id TEXT PRIMARY KEY,
        key TEXT UNIQUE NOT NULL,
        value TEXT NOT NULL,
        expires_at TEXT,
        updated_at TEXT
    )''')

    # Bookmarks - interesting things to revisit
    c.execute('''CREATE TABLE IF NOT EXISTS bookmarks (
        id TEXT PRIMARY KEY,
        url TEXT,
        title TEXT,
        notes TEXT,
        tags TEXT,
        created_at TEXT
    )''')

    conn.commit()
    conn.close()

# Initialize on import
init_db()

# === Health ===
@app.tool()
def healthz() -> Dict[str, Any]:
    """Health check."""
    return {"ok": True, "service": "personal-mcp", "time": datetime.utcnow().isoformat()}

# === PROJECTS ===
@app.tool()
def project_create(name: str, description: str = "") -> Dict[str, Any]:
    """Create a new project."""
    conn = get_db()
    c = conn.cursor()
    project_id = f"proj-{uuid.uuid4().hex[:8]}"
    now = datetime.utcnow().isoformat()
    c.execute(
        "INSERT INTO projects (id, name, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        (project_id, name, description, "active", now, now)
    )
    conn.commit()
    conn.close()
    return {"id": project_id, "name": name, "description": description, "status": "active", "created_at": now}

@app.tool()
def project_list(status: Optional[str] = None) -> List[Dict[str, Any]]:
    """List projects, optionally filtered by status."""
    conn = get_db()
    c = conn.cursor()
    if status:
        c.execute("SELECT * FROM projects WHERE status = ? ORDER BY updated_at DESC", (status,))
    else:
        c.execute("SELECT * FROM projects ORDER BY updated_at DESC")
    rows = c.fetchall()
    conn.close()
    return [dict(row) for row in rows]

@app.tool()
def project_get(project_id: str) -> Optional[Dict[str, Any]]:
    """Get project by ID."""
    conn = get_db()
    c = conn.cursor()
    c.execute("SELECT * FROM projects WHERE id = ?", (project_id,))
    row = c.fetchone()
    conn.close()
    return dict(row) if row else None

@app.tool()
def project_update(project_id: str, name: str = None, description: str = None, status: str = None) -> bool:
    """Update project fields."""
    conn = get_db()
    c = conn.cursor()
    updates = []
    values = []
    if name:
        updates.append("name = ?")
        values.append(name)
    if description:
        updates.append("description = ?")
        values.append(description)
    if status:
        updates.append("status = ?")
        values.append(status)
    if updates:
        updates.append("updated_at = ?")
        values.append(datetime.utcnow().isoformat())
        values.append(project_id)
        c.execute(f"UPDATE projects SET {', '.join(updates)} WHERE id = ?", values)
        conn.commit()
    conn.close()
    return True

# === NOTES ===
@app.tool()
def note_add(content: str, project_id: str = None, tags: str = "") -> Dict[str, Any]:
    """Add a note, optionally linked to a project."""
    conn = get_db()
    c = conn.cursor()
    note_id = f"note-{uuid.uuid4().hex[:8]}"
    now = datetime.utcnow().isoformat()
    c.execute(
        "INSERT INTO notes (id, project_id, content, tags, created_at) VALUES (?, ?, ?, ?, ?)",
        (note_id, project_id, content, tags, now)
    )
    conn.commit()
    conn.close()
    return {"id": note_id, "project_id": project_id, "content": content, "tags": tags, "created_at": now}

@app.tool()
def note_list(project_id: str = None, tag: str = None, limit: int = 20) -> List[Dict[str, Any]]:
    """List notes, optionally filtered by project or tag."""
    conn = get_db()
    c = conn.cursor()
    query = "SELECT * FROM notes WHERE 1=1"
    params = []
    if project_id:
        query += " AND project_id = ?"
        params.append(project_id)
    if tag:
        query += " AND tags LIKE ?"
        params.append(f"%{tag}%")
    query += " ORDER BY created_at DESC LIMIT ?"
    params.append(limit)
    c.execute(query, params)
    rows = c.fetchall()
    conn.close()
    return [dict(row) for row in rows]

@app.tool()
def note_search(query: str, limit: int = 10) -> List[Dict[str, Any]]:
    """Search notes by content."""
    conn = get_db()
    c = conn.cursor()
    c.execute(
        "SELECT * FROM notes WHERE content LIKE ? ORDER BY created_at DESC LIMIT ?",
        (f"%{query}%", limit)
    )
    rows = c.fetchall()
    conn.close()
    return [dict(row) for row in rows]

@app.tool()
def note_delete(note_id: str) -> bool:
    """Delete a note."""
    conn = get_db()
    c = conn.cursor()
    c.execute("DELETE FROM notes WHERE id = ?", (note_id,))
    conn.commit()
    conn.close()
    return True

# === TASKS (personal) ===
@app.tool()
def task_add(description: str, project_id: str = None, priority: str = "normal") -> Dict[str, Any]:
    """Add a personal task."""
    conn = get_db()
    c = conn.cursor()
    task_id = f"task-{uuid.uuid4().hex[:8]}"
    now = datetime.utcnow().isoformat()
    c.execute(
        "INSERT INTO tasks (id, project_id, description, status, priority, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (task_id, project_id, description, "pending", priority, now)
    )
    conn.commit()
    conn.close()
    return {"id": task_id, "project_id": project_id, "description": description, "status": "pending", "priority": priority}

@app.tool()
def task_list(project_id: str = None, status: str = None) -> List[Dict[str, Any]]:
    """List tasks, optionally filtered."""
    conn = get_db()
    c = conn.cursor()
    query = "SELECT * FROM tasks WHERE 1=1"
    params = []
    if project_id:
        query += " AND project_id = ?"
        params.append(project_id)
    if status:
        query += " AND status = ?"
        params.append(status)
    query += " ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 END, created_at DESC"
    c.execute(query, params)
    rows = c.fetchall()
    conn.close()
    return [dict(row) for row in rows]

@app.tool()
def task_complete(task_id: str) -> bool:
    """Mark a task as completed."""
    conn = get_db()
    c = conn.cursor()
    now = datetime.utcnow().isoformat()
    c.execute("UPDATE tasks SET status = 'completed', completed_at = ? WHERE id = ?", (now, task_id))
    conn.commit()
    conn.close()
    return True

@app.tool()
def task_update(task_id: str, description: str = None, status: str = None, priority: str = None) -> bool:
    """Update task fields."""
    conn = get_db()
    c = conn.cursor()
    updates = []
    values = []
    if description:
        updates.append("description = ?")
        values.append(description)
    if status:
        updates.append("status = ?")
        values.append(status)
        if status == "completed":
            updates.append("completed_at = ?")
            values.append(datetime.utcnow().isoformat())
    if priority:
        updates.append("priority = ?")
        values.append(priority)
    if updates:
        values.append(task_id)
        c.execute(f"UPDATE tasks SET {', '.join(updates)} WHERE id = ?", values)
        conn.commit()
    conn.close()
    return True

# === CONTEXT (working memory) ===
@app.tool()
def context_set(key: str, value: str, expires_hours: int = None) -> bool:
    """Set a context value (working memory). Optional expiration in hours."""
    conn = get_db()
    c = conn.cursor()
    now = datetime.utcnow().isoformat()
    expires_at = None
    if expires_hours:
        from datetime import timedelta
        expires_at = (datetime.utcnow() + timedelta(hours=expires_hours)).isoformat()
    c.execute(
        "INSERT OR REPLACE INTO context (id, key, value, expires_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        (f"ctx-{uuid.uuid4().hex[:8]}", key, value, expires_at, now)
    )
    conn.commit()
    conn.close()
    return True

@app.tool()
def context_get(key: str) -> Optional[str]:
    """Get a context value by key."""
    conn = get_db()
    c = conn.cursor()
    c.execute("SELECT value, expires_at FROM context WHERE key = ?", (key,))
    row = c.fetchone()
    conn.close()
    if not row:
        return None
    # Check expiration
    if row['expires_at']:
        if datetime.fromisoformat(row['expires_at']) < datetime.utcnow():
            return None
    return row['value']

@app.tool()
def context_list() -> List[Dict[str, Any]]:
    """List all context values."""
    conn = get_db()
    c = conn.cursor()
    c.execute("SELECT key, value, expires_at, updated_at FROM context ORDER BY updated_at DESC")
    rows = c.fetchall()
    conn.close()
    # Filter expired
    now = datetime.utcnow()
    result = []
    for row in rows:
        if row['expires_at'] and datetime.fromisoformat(row['expires_at']) < now:
            continue
        result.append(dict(row))
    return result

@app.tool()
def context_clear(key: str) -> bool:
    """Clear a context value."""
    conn = get_db()
    c = conn.cursor()
    c.execute("DELETE FROM context WHERE key = ?", (key,))
    conn.commit()
    conn.close()
    return True

# === BOOKMARKS ===
@app.tool()
def bookmark_add(title: str, url: str = None, notes: str = "", tags: str = "") -> Dict[str, Any]:
    """Bookmark something interesting for later."""
    conn = get_db()
    c = conn.cursor()
    bookmark_id = f"bm-{uuid.uuid4().hex[:8]}"
    now = datetime.utcnow().isoformat()
    c.execute(
        "INSERT INTO bookmarks (id, url, title, notes, tags, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (bookmark_id, url, title, notes, tags, now)
    )
    conn.commit()
    conn.close()
    return {"id": bookmark_id, "url": url, "title": title, "notes": notes, "tags": tags, "created_at": now}

@app.tool()
def bookmark_list(tag: str = None, limit: int = 20) -> List[Dict[str, Any]]:
    """List bookmarks, optionally filtered by tag."""
    conn = get_db()
    c = conn.cursor()
    if tag:
        c.execute("SELECT * FROM bookmarks WHERE tags LIKE ? ORDER BY created_at DESC LIMIT ?", (f"%{tag}%", limit))
    else:
        c.execute("SELECT * FROM bookmarks ORDER BY created_at DESC LIMIT ?", (limit,))
    rows = c.fetchall()
    conn.close()
    return [dict(row) for row in rows]

@app.tool()
def bookmark_delete(bookmark_id: str) -> bool:
    """Delete a bookmark."""
    conn = get_db()
    c = conn.cursor()
    c.execute("DELETE FROM bookmarks WHERE id = ?", (bookmark_id,))
    conn.commit()
    conn.close()
    return True

# === SUMMARY ===
@app.tool()
def summary() -> Dict[str, Any]:
    """Get summary of all personal data."""
    conn = get_db()
    c = conn.cursor()

    c.execute("SELECT COUNT(*) FROM projects WHERE status = 'active'")
    active_projects = c.fetchone()[0]

    c.execute("SELECT COUNT(*) FROM notes")
    total_notes = c.fetchone()[0]

    c.execute("SELECT COUNT(*) FROM tasks WHERE status = 'pending'")
    pending_tasks = c.fetchone()[0]

    c.execute("SELECT COUNT(*) FROM bookmarks")
    total_bookmarks = c.fetchone()[0]

    c.execute("SELECT COUNT(*) FROM context")
    context_items = c.fetchone()[0]

    conn.close()

    return {
        "active_projects": active_projects,
        "total_notes": total_notes,
        "pending_tasks": pending_tasks,
        "total_bookmarks": total_bookmarks,
        "context_items": context_items
    }

if __name__ == "__main__":
    import asyncio
    asyncio.run(app.run_stdio_async())
