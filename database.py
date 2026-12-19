"""
SmartTask data layer.

This file contains everything that talks to the SQLite database:
  * the table definitions (schema)
  * first-run setup (default categories, preferences, sample tasks)
  * all the queries used by the Flask routes in app.py
  * statistics for the dashboard / analytics pages
  * backup (export) and restore (import) helpers

Tables
------
categories            task categories (Personal, College, ...)
tasks                 the tasks themselves (soft-deleted via deleted_at)
subtasks              checklist items that belong to a task
tags / task_tags      free-form tags and the many-to-many link to tasks
preferences           key/value user settings (theme, profile, goals ...)
reminder_settings     one row with the reminder options
productivity_history  one row per day: tasks completed, focus minutes ...
"""
import calendar
import os
import sqlite3
from collections import defaultdict
from datetime import date, datetime, timedelta

from flask import current_app, g

# --------------------------------------------------------------------------
# Constants
# --------------------------------------------------------------------------
DEFAULT_CATEGORIES = [
    ("Personal", "#8b5cf6", "fa-user"),
    ("College", "#3b82f6", "fa-graduation-cap"),
    ("Projects", "#10b981", "fa-diagram-project"),
    ("Shopping", "#f59e0b", "fa-cart-shopping"),
    ("Health", "#ef4444", "fa-heart-pulse"),
    ("Other", "#64748b", "fa-ellipsis"),
]

DEFAULT_PREFERENCES = {
    "user_name": "Guest",
    "user_email": "",
    "theme": "light",            # light | dark | system
    "accent": "indigo",          # indigo | violet | blue | emerald | rose | amber
    "week_start": "monday",      # monday | sunday
    "daily_goal": "5",           # tasks per day
    "focus_minutes": "25",
    "short_break_minutes": "5",
    "long_break_minutes": "15",
    "long_break_every": "4",
    "auto_start_breaks": "0",
    "sound_enabled": "1",
    "seeded": "0",
}

DEFAULT_REMINDER_SETTINGS = {
    "enabled": 1,
    "remind_before": 30,         # minutes
    "overdue_alerts": 1,
    "daily_summary": 1,
    "summary_time": "09:00",
    "browser_notifications": 0,
}

TRASH_RETENTION_DAYS = 30

TABLE_ORDER = [
    "categories", "tags", "tasks", "subtasks", "task_tags",
    "preferences", "reminder_settings", "productivity_history",
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS categories (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    color       TEXT    NOT NULL DEFAULT '#6366f1',
    icon        TEXT    NOT NULL DEFAULT 'fa-folder',
    is_default  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS tasks (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    title               TEXT    NOT NULL,
    description         TEXT    NOT NULL DEFAULT '',
    notes               TEXT    NOT NULL DEFAULT '',
    due_date            TEXT,
    due_time            TEXT,
    priority            TEXT    NOT NULL DEFAULT 'medium'
                        CHECK (priority IN ('high','medium','low')),
    category_id         INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    status              TEXT    NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','completed')),
    is_starred          INTEGER NOT NULL DEFAULT 0,
    my_day_date         TEXT,
    recurrence          TEXT    NOT NULL DEFAULT 'none'
                        CHECK (recurrence IN ('none','daily','weekdays','weekly','monthly')),
    recurrence_spawned  INTEGER NOT NULL DEFAULT 0,
    created_at          TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at          TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    completed_at        TEXT,
    deleted_at          TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_due      ON tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_status   ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_deleted  ON tasks(deleted_at);
CREATE INDEX IF NOT EXISTS idx_tasks_category ON tasks(category_id);

CREATE TABLE IF NOT EXISTS subtasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    title       TEXT    NOT NULL,
    is_done     INTEGER NOT NULL DEFAULT 0,
    position    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_subtasks_task ON subtasks(task_id);

CREATE TABLE IF NOT EXISTS tags (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    name  TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS task_tags (
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
    PRIMARY KEY (task_id, tag_id)
);

CREATE TABLE IF NOT EXISTS preferences (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS reminder_settings (
    id                    INTEGER PRIMARY KEY CHECK (id = 1),
    enabled               INTEGER NOT NULL DEFAULT 1,
    remind_before         INTEGER NOT NULL DEFAULT 30,
    overdue_alerts        INTEGER NOT NULL DEFAULT 1,
    daily_summary         INTEGER NOT NULL DEFAULT 1,
    summary_time          TEXT    NOT NULL DEFAULT '09:00',
    browser_notifications INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS productivity_history (
    date            TEXT PRIMARY KEY,
    tasks_completed INTEGER NOT NULL DEFAULT 0,
    focus_minutes   INTEGER NOT NULL DEFAULT 0,
    pomodoros       INTEGER NOT NULL DEFAULT 0
);
"""

PRIORITY_RANK = "CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END"

SORTS = {
    "due_asc": f"(t.due_date IS NULL), t.due_date ASC, (t.due_time IS NULL), t.due_time ASC, {PRIORITY_RANK} ASC, t.id ASC",
    "due_desc": f"(t.due_date IS NULL), t.due_date DESC, (t.due_time IS NULL), t.due_time DESC, {PRIORITY_RANK} ASC, t.id ASC",
    "priority_high": f"{PRIORITY_RANK} ASC, (t.due_date IS NULL), t.due_date ASC, (t.due_time IS NULL), t.due_time ASC, t.id ASC",
    "priority_low": f"{PRIORITY_RANK} DESC, (t.due_date IS NULL), t.due_date ASC, (t.due_time IS NULL), t.due_time ASC, t.id ASC",
    "created_new": "t.created_at DESC, t.id DESC",
    "created_old": "t.created_at ASC, t.id ASC",
    "completed_new": "t.completed_at DESC, t.id DESC",
    "title_az": "t.title COLLATE NOCASE ASC, t.id ASC",
}

TASK_SELECT = """
SELECT t.*, c.name AS category_name, c.color AS category_color, c.icon AS category_icon
FROM tasks t
LEFT JOIN categories c ON c.id = t.category_id
"""


# --------------------------------------------------------------------------
# Time helpers
# --------------------------------------------------------------------------
def now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def today_str():
    return date.today().isoformat()


def now_time_str():
    return datetime.now().strftime("%H:%M")


def _chunks(items, size=400):
    for i in range(0, len(items), size):
        yield items[i:i + size]


# --------------------------------------------------------------------------
# Connection handling
# --------------------------------------------------------------------------
def connect(path):
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def get_db():
    """Return the database connection for the current request."""
    if "db" not in g:
        g.db = connect(current_app.config["DATABASE_PATH"])
    return g.db


def close_db(_error=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db(app):
    """Create tables and default data the first time the app runs."""
    app.teardown_appcontext(close_db)
    conn = connect(app.config["DATABASE_PATH"])
    try:
        with conn:
            conn.executescript(SCHEMA)
            ensure_defaults(conn)
            purge_old_trash(conn)
            if get_pref(conn, "seeded") != "1":
                if conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0] == 0:
                    seed_sample_data(conn)
                set_pref(conn, "seeded", "1")
    finally:
        conn.close()


def ensure_defaults(db):
    """Make sure default categories, preferences and reminder settings exist."""
    if db.execute("SELECT COUNT(*) FROM categories").fetchone()[0] == 0:
        for name, color, icon in DEFAULT_CATEGORIES:
            db.execute(
                "INSERT INTO categories (name, color, icon, is_default) VALUES (?,?,?,1)",
                (name, color, icon),
            )
    for key, value in DEFAULT_PREFERENCES.items():
        db.execute("INSERT OR IGNORE INTO preferences (key, value) VALUES (?,?)", (key, value))
    db.execute(
        """INSERT OR IGNORE INTO reminder_settings
           (id, enabled, remind_before, overdue_alerts, daily_summary, summary_time, browser_notifications)
           VALUES (1, ?, ?, ?, ?, ?, ?)""",
        tuple(DEFAULT_REMINDER_SETTINGS[k] for k in (
            "enabled", "remind_before", "overdue_alerts", "daily_summary",
            "summary_time", "browser_notifications")),
    )


# --------------------------------------------------------------------------
# Preferences & reminder settings
# --------------------------------------------------------------------------
def get_pref(db, key, default=None):
    row = db.execute("SELECT value FROM preferences WHERE key=?", (key,)).fetchone()
    return row["value"] if row else default


def set_pref(db, key, value):
    db.execute(
        "INSERT INTO preferences (key, value) VALUES (?,?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, str(value)),
    )


def get_preferences(db):
    prefs = dict(DEFAULT_PREFERENCES)
    for row in db.execute("SELECT key, value FROM preferences"):
        prefs[row["key"]] = row["value"]
    prefs.pop("seeded", None)
    return prefs


def get_reminder_settings(db):
    row = db.execute("SELECT * FROM reminder_settings WHERE id=1").fetchone()
    if not row:
        ensure_defaults(db)
        row = db.execute("SELECT * FROM reminder_settings WHERE id=1").fetchone()
    data = dict(row)
    data.pop("id", None)
    for key in ("enabled", "overdue_alerts", "daily_summary", "browser_notifications"):
        data[key] = bool(data[key])
    return data


def save_reminder_settings(db, data):
    db.execute(
        """UPDATE reminder_settings SET enabled=?, remind_before=?, overdue_alerts=?,
           daily_summary=?, summary_time=?, browser_notifications=? WHERE id=1""",
        (
            int(data["enabled"]), int(data["remind_before"]), int(data["overdue_alerts"]),
            int(data["daily_summary"]), data["summary_time"], int(data["browser_notifications"]),
        ),
    )


# --------------------------------------------------------------------------
# Categories
# --------------------------------------------------------------------------
def list_categories(db):
    rows = db.execute(
        """SELECT c.*,
                  SUM(CASE WHEN t.deleted_at IS NULL AND t.status='pending'   THEN 1 ELSE 0 END) AS pending_count,
                  SUM(CASE WHEN t.deleted_at IS NULL AND t.status='completed' THEN 1 ELSE 0 END) AS completed_count
           FROM categories c LEFT JOIN tasks t ON t.category_id = c.id
           GROUP BY c.id ORDER BY c.is_default DESC, c.id ASC"""
    ).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        d["is_default"] = bool(d["is_default"])
        d["pending_count"] = d["pending_count"] or 0
        d["completed_count"] = d["completed_count"] or 0
        result.append(d)
    return result


def get_category(db, category_id):
    return db.execute("SELECT * FROM categories WHERE id=?", (category_id,)).fetchone()


def category_name_taken(db, name, exclude_id=None):
    row = db.execute("SELECT id FROM categories WHERE name = ? COLLATE NOCASE", (name,)).fetchone()
    return bool(row) and row["id"] != exclude_id


def create_category(db, name, color, icon):
    cur = db.execute(
        "INSERT INTO categories (name, color, icon, is_default) VALUES (?,?,?,0)", (name, color, icon)
    )
    return cur.lastrowid


def update_category(db, category_id, name, color, icon):
    db.execute("UPDATE categories SET name=?, color=?, icon=? WHERE id=?", (name, color, icon, category_id))


def delete_category(db, category_id):
    """Delete a custom category. Its tasks are moved to 'Other'."""
    other = db.execute("SELECT id FROM categories WHERE name='Other' COLLATE NOCASE").fetchone()
    fallback = other["id"] if other else None
    db.execute("UPDATE tasks SET category_id=? WHERE category_id=?", (fallback, category_id))
    db.execute("DELETE FROM categories WHERE id=?", (category_id,))


def default_category_id(db):
    row = db.execute("SELECT id FROM categories WHERE name='Other' COLLATE NOCASE").fetchone()
    if row:
        return row["id"]
    row = db.execute("SELECT id FROM categories ORDER BY id LIMIT 1").fetchone()
    return row["id"] if row else None


# --------------------------------------------------------------------------
# Tags
# --------------------------------------------------------------------------
def list_tags(db):
    rows = db.execute(
        """SELECT g.name, COUNT(t.id) AS n FROM tags g
           JOIN task_tags tt ON tt.tag_id = g.id
           JOIN tasks t ON t.id = tt.task_id AND t.deleted_at IS NULL
           GROUP BY g.id ORDER BY n DESC, g.name"""
    ).fetchall()
    return [{"name": r["name"], "count": r["n"]} for r in rows]


def _get_or_create_tag(db, name):
    db.execute("INSERT OR IGNORE INTO tags (name) VALUES (?)", (name,))
    return db.execute("SELECT id FROM tags WHERE name = ? COLLATE NOCASE", (name,)).fetchone()["id"]


def set_task_tags(db, task_id, tags):
    db.execute("DELETE FROM task_tags WHERE task_id=?", (task_id,))
    for name in tags:
        tag_id = _get_or_create_tag(db, name)
        db.execute("INSERT OR IGNORE INTO task_tags (task_id, tag_id) VALUES (?,?)", (task_id, tag_id))
    cleanup_tags(db)


def cleanup_tags(db):
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM task_tags)")


# --------------------------------------------------------------------------
# Tasks: reading
# --------------------------------------------------------------------------
def _hydrate(db, rows):
    """Turn raw task rows into JSON-ready dicts (with tags and subtasks)."""
    if not rows:
        return []
    today = today_str()
    now_t = now_time_str()
    ids = [r["id"] for r in rows]
    tags = defaultdict(list)
    subs = defaultdict(list)
    for chunk in _chunks(ids):
        ph = ",".join("?" * len(chunk))
        for r in db.execute(
            f"""SELECT tt.task_id, g.name FROM task_tags tt
                JOIN tags g ON g.id = tt.tag_id
                WHERE tt.task_id IN ({ph}) ORDER BY g.name COLLATE NOCASE""", chunk):
            tags[r["task_id"]].append(r["name"])
        for r in db.execute(
            f"""SELECT id, task_id, title, is_done FROM subtasks
                WHERE task_id IN ({ph}) ORDER BY position, id""", chunk):
            subs[r["task_id"]].append({"id": r["id"], "title": r["title"], "is_done": bool(r["is_done"])})

    result = []
    for r in rows:
        d = dict(r)
        d["is_starred"] = bool(d["is_starred"])
        d["in_my_day"] = d.get("my_day_date") == today
        d["tags"] = tags.get(d["id"], [])
        d["subtasks"] = subs.get(d["id"], [])
        d["subtasks_total"] = len(d["subtasks"])
        d["subtasks_done"] = sum(1 for s in d["subtasks"] if s["is_done"])
        d["is_overdue"] = bool(
            d["status"] == "pending" and d["due_date"] and (
                d["due_date"] < today or (d["due_date"] == today and d["due_time"] and d["due_time"] < now_t)
            )
        )
        d.pop("recurrence_spawned", None)
        d.pop("my_day_date", None)
        result.append(d)
    return result


def _escape_like(text):
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _overdue_sql():
    today, now_t = today_str(), now_time_str()
    sql = ("(t.status='pending' AND t.due_date IS NOT NULL AND "
           "(t.due_date < ? OR (t.due_date = ? AND t.due_time IS NOT NULL AND t.due_time < ?)))")
    return sql, [today, today, now_t]


def list_tasks(db, view="all", status=None, priority=None, category_id=None, search=None,
               date_filter=None, date_from=None, date_to=None, tag=None, sort=None, limit=None):
    today = today_str()
    where = ["t.deleted_at IS NULL"]
    args = []

    # ---- views (the different pages of the app) ----
    if view == "myday":
        where.append("(t.my_day_date = ? OR t.due_date = ?)")
        args += [today, today]
    elif view == "upcoming":
        where.append("t.status='pending' AND t.due_date > ?")
        args.append(today)
    elif view == "important":
        where.append("t.is_starred = 1")
    elif view == "completed":
        where.append("t.status='completed'")
    elif view == "overdue":
        sql, a = _overdue_sql()
        where.append(sql)
        args += a
    elif view == "today":
        where.append("t.status='pending' AND t.due_date = ?")
        args.append(today)
    elif view == "suggested":
        three = (date.today() + timedelta(days=3)).isoformat()
        where.append(
            "t.status='pending' AND (t.my_day_date IS NULL OR t.my_day_date != ?) "
            "AND t.due_date IS NOT NULL AND t.due_date != ? "
            "AND (t.due_date < ? OR (t.priority='high' AND t.due_date <= ?))"
        )
        args += [today, today, today, three]

    # ---- filters ----
    if status in ("pending", "completed"):
        where.append("t.status = ?")
        args.append(status)
    if priority in ("high", "medium", "low"):
        where.append("t.priority = ?")
        args.append(priority)
    if category_id:
        where.append("t.category_id = ?")
        args.append(category_id)
    if tag:
        where.append("EXISTS (SELECT 1 FROM task_tags tt JOIN tags g ON g.id=tt.tag_id "
                     "WHERE tt.task_id=t.id AND g.name = ? COLLATE NOCASE)")
        args.append(tag)
    if search:
        like = f"%{_escape_like(search)}%"
        where.append(
            "(t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\' OR t.notes LIKE ? ESCAPE '\\' "
            "OR EXISTS (SELECT 1 FROM task_tags tt JOIN tags g ON g.id=tt.tag_id "
            "           WHERE tt.task_id=t.id AND g.name LIKE ? ESCAPE '\\') "
            "OR EXISTS (SELECT 1 FROM subtasks s WHERE s.task_id=t.id AND s.title LIKE ? ESCAPE '\\'))"
        )
        args += [like] * 5

    d0 = date.today()
    if date_filter == "overdue":
        sql, a = _overdue_sql()
        where.append(sql)
        args += a
    elif date_filter == "today":
        where.append("t.due_date = ?")
        args.append(today)
    elif date_filter == "tomorrow":
        where.append("t.due_date = ?")
        args.append((d0 + timedelta(days=1)).isoformat())
    elif date_filter == "week":
        where.append("t.due_date BETWEEN ? AND ?")
        args += [today, (d0 + timedelta(days=6)).isoformat()]
    elif date_filter == "month":
        where.append("t.due_date BETWEEN ? AND ?")
        args += [today, (d0 + timedelta(days=29)).isoformat()]
    elif date_filter == "nodate":
        where.append("t.due_date IS NULL")
    if date_from:
        where.append("t.due_date >= ?")
        args.append(date_from)
    if date_to:
        where.append("t.due_date <= ?")
        args.append(date_to)

    if sort not in SORTS:
        sort = "completed_new" if view == "completed" else "due_asc"
    sql = f"{TASK_SELECT} WHERE {' AND '.join(where)} ORDER BY {SORTS[sort]}"
    if limit:
        sql += " LIMIT ?"
        args.append(int(limit))
    return _hydrate(db, db.execute(sql, args).fetchall())


def get_task(db, task_id, include_deleted=False):
    sql = f"{TASK_SELECT} WHERE t.id = ?"
    if not include_deleted:
        sql += " AND t.deleted_at IS NULL"
    rows = db.execute(sql, (task_id,)).fetchall()
    hydrated = _hydrate(db, rows)
    return hydrated[0] if hydrated else None


def find_duplicate(db, title, due_date, category_id, exclude_id=None):
    sql = ("SELECT id FROM tasks WHERE deleted_at IS NULL AND status='pending' "
           "AND title = ? COLLATE NOCASE AND IFNULL(due_date,'') = ? AND IFNULL(category_id,0) = ?")
    args = [title, due_date or "", category_id or 0]
    if exclude_id:
        sql += " AND id != ?"
        args.append(exclude_id)
    return db.execute(sql, args).fetchone() is not None


# --------------------------------------------------------------------------
# Tasks: writing
# --------------------------------------------------------------------------
def create_task(db, data):
    now = now_str()
    my_day = today_str() if data.get("in_my_day") else None
    cur = db.execute(
        """INSERT INTO tasks (title, description, notes, due_date, due_time, priority, category_id,
                              is_starred, my_day_date, recurrence, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (data["title"], data["description"], data["notes"], data["due_date"], data["due_time"],
         data["priority"], data["category_id"], int(data["is_starred"]), my_day,
         data["recurrence"], now, now),
    )
    task_id = cur.lastrowid
    set_task_tags(db, task_id, data["tags"])
    sync_subtasks(db, task_id, data["subtasks"])
    return task_id


def update_task(db, task_id, data):
    row = db.execute("SELECT my_day_date FROM tasks WHERE id=? AND deleted_at IS NULL", (task_id,)).fetchone()
    if not row:
        return False
    today = today_str()
    my_day = row["my_day_date"]
    if data.get("in_my_day"):
        my_day = today
    elif my_day == today:
        my_day = None
    db.execute(
        """UPDATE tasks SET title=?, description=?, notes=?, due_date=?, due_time=?, priority=?,
                  category_id=?, is_starred=?, my_day_date=?, recurrence=?, updated_at=?
           WHERE id=?""",
        (data["title"], data["description"], data["notes"], data["due_date"], data["due_time"],
         data["priority"], data["category_id"], int(data["is_starred"]), my_day,
         data["recurrence"], now_str(), task_id),
    )
    set_task_tags(db, task_id, data["tags"])
    sync_subtasks(db, task_id, data["subtasks"])
    return True


def sync_subtasks(db, task_id, subtasks):
    """Make the stored subtasks match the list sent from the form."""
    existing = {r["id"] for r in db.execute("SELECT id FROM subtasks WHERE task_id=?", (task_id,))}
    keep = set()
    for position, sub in enumerate(subtasks):
        sub_id = sub.get("id")
        if sub_id in existing:
            keep.add(sub_id)
            db.execute("UPDATE subtasks SET title=?, is_done=?, position=? WHERE id=?",
                       (sub["title"], int(sub["is_done"]), position, sub_id))
        else:
            db.execute("INSERT INTO subtasks (task_id, title, is_done, position) VALUES (?,?,?,?)",
                       (task_id, sub["title"], int(sub["is_done"]), position))
    for sub_id in existing - keep:
        db.execute("DELETE FROM subtasks WHERE id=?", (sub_id,))


def bump_history(db, day, completed=0, focus=0, pomodoros=0):
    db.execute(
        """INSERT INTO productivity_history (date, tasks_completed, focus_minutes, pomodoros)
           VALUES (?,?,?,?)
           ON CONFLICT(date) DO UPDATE SET
             tasks_completed = MAX(0, tasks_completed + ?),
             focus_minutes   = MAX(0, focus_minutes + ?),
             pomodoros       = MAX(0, pomodoros + ?)""",
        (day, max(0, completed), max(0, focus), max(0, pomodoros), completed, focus, pomodoros),
    )


def _add_months(d, months):
    month_index = d.month - 1 + months
    year = d.year + month_index // 12
    month = month_index % 12 + 1
    day = min(d.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def _advance(d, recurrence):
    if recurrence == "daily":
        return d + timedelta(days=1)
    if recurrence == "weekdays":
        nxt = d + timedelta(days=1)
        while nxt.weekday() >= 5:
            nxt += timedelta(days=1)
        return nxt
    if recurrence == "weekly":
        return d + timedelta(days=7)
    if recurrence == "monthly":
        return _add_months(d, 1)
    return d + timedelta(days=1)


def next_due_date(due, recurrence, today=None):
    """Next occurrence of a recurring task (never earlier than today)."""
    today = today or date.today()
    nxt = _advance(due, recurrence)
    guard = 0
    while nxt < today and guard < 4000:
        nxt = _advance(nxt, recurrence)
        guard += 1
    return nxt


def _spawn_next_occurrence(db, row):
    due = date.fromisoformat(row["due_date"])
    nxt = next_due_date(due, row["recurrence"]).isoformat()
    if find_duplicate(db, row["title"], nxt, row["category_id"]):
        return None
    now = now_str()
    cur = db.execute(
        """INSERT INTO tasks (title, description, notes, due_date, due_time, priority, category_id,
                              is_starred, recurrence, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (row["title"], row["description"], row["notes"], nxt, row["due_time"], row["priority"],
         row["category_id"], row["is_starred"], row["recurrence"], now, now),
    )
    new_id = cur.lastrowid
    for r in db.execute("SELECT tag_id FROM task_tags WHERE task_id=?", (row["id"],)).fetchall():
        db.execute("INSERT OR IGNORE INTO task_tags (task_id, tag_id) VALUES (?,?)", (new_id, r["tag_id"]))
    for r in db.execute("SELECT title, position FROM subtasks WHERE task_id=? ORDER BY position, id", (row["id"],)):
        db.execute("INSERT INTO subtasks (task_id, title, is_done, position) VALUES (?,?,0,?)",
                   (new_id, r["title"], r["position"]))
    return new_id


def toggle_complete(db, task_id):
    """Complete a pending task (or re-open a completed one). Returns (task, next_task)."""
    row = db.execute("SELECT * FROM tasks WHERE id=? AND deleted_at IS NULL", (task_id,)).fetchone()
    if not row:
        return None, None
    now = now_str()
    next_task = None
    if row["status"] == "pending":
        db.execute("UPDATE tasks SET status='completed', completed_at=?, updated_at=? WHERE id=?",
                   (now, now, task_id))
        bump_history(db, today_str(), completed=1)
        if row["recurrence"] != "none" and row["due_date"] and not row["recurrence_spawned"]:
            new_id = _spawn_next_occurrence(db, row)
            db.execute("UPDATE tasks SET recurrence_spawned=1 WHERE id=?", (task_id,))
            if new_id:
                next_task = get_task(db, new_id)
    else:
        completed_day = (row["completed_at"] or now)[:10]
        db.execute("UPDATE tasks SET status='pending', completed_at=NULL, updated_at=? WHERE id=?", (now, task_id))
        bump_history(db, completed_day, completed=-1)
    return get_task(db, task_id), next_task


def toggle_star(db, task_id):
    cur = db.execute(
        "UPDATE tasks SET is_starred = 1 - is_starred, updated_at=? WHERE id=? AND deleted_at IS NULL",
        (now_str(), task_id))
    return cur.rowcount > 0


def toggle_my_day(db, task_id):
    row = db.execute("SELECT my_day_date FROM tasks WHERE id=? AND deleted_at IS NULL", (task_id,)).fetchone()
    if not row:
        return False
    today = today_str()
    new_value = None if row["my_day_date"] == today else today
    db.execute("UPDATE tasks SET my_day_date=?, updated_at=? WHERE id=?", (new_value, now_str(), task_id))
    return True


# ---- subtasks ----
def add_subtask(db, task_id, title):
    pos = db.execute("SELECT COALESCE(MAX(position),-1)+1 FROM subtasks WHERE task_id=?", (task_id,)).fetchone()[0]
    cur = db.execute("INSERT INTO subtasks (task_id, title, is_done, position) VALUES (?,?,0,?)",
                     (task_id, title, pos))
    return cur.lastrowid


def get_subtask(db, subtask_id):
    return db.execute("SELECT * FROM subtasks WHERE id=?", (subtask_id,)).fetchone()


# ---- trash ----
def soft_delete_task(db, task_id):
    cur = db.execute("UPDATE tasks SET deleted_at=?, my_day_date=NULL WHERE id=? AND deleted_at IS NULL",
                     (now_str(), task_id))
    return cur.rowcount > 0


def restore_task(db, task_id):
    cur = db.execute("UPDATE tasks SET deleted_at=NULL, updated_at=? WHERE id=? AND deleted_at IS NOT NULL",
                     (now_str(), task_id))
    return cur.rowcount > 0


def purge_task(db, task_id):
    cur = db.execute("DELETE FROM tasks WHERE id=? AND deleted_at IS NOT NULL", (task_id,))
    cleanup_tags(db)
    return cur.rowcount > 0


def empty_trash(db):
    cur = db.execute("DELETE FROM tasks WHERE deleted_at IS NOT NULL")
    cleanup_tags(db)
    return cur.rowcount


def purge_old_trash(db):
    cutoff = (datetime.now() - timedelta(days=TRASH_RETENTION_DAYS)).strftime("%Y-%m-%d %H:%M:%S")
    db.execute("DELETE FROM tasks WHERE deleted_at IS NOT NULL AND deleted_at < ?", (cutoff,))
    cleanup_tags(db)


def list_trash(db):
    rows = db.execute(f"{TASK_SELECT} WHERE t.deleted_at IS NOT NULL ORDER BY t.deleted_at DESC").fetchall()
    tasks = _hydrate(db, rows)
    for t in tasks:
        deleted = datetime.strptime(t["deleted_at"], "%Y-%m-%d %H:%M:%S")
        left = TRASH_RETENTION_DAYS - (datetime.now() - deleted).days
        t["days_left"] = max(0, left)
    return tasks


def clear_completed(db):
    cur = db.execute("UPDATE tasks SET deleted_at=? WHERE status='completed' AND deleted_at IS NULL", (now_str(),))
    return cur.rowcount


# --------------------------------------------------------------------------
# Productivity: focus sessions, streaks, statistics
# --------------------------------------------------------------------------
def log_focus(db, minutes, pomodoros=1):
    bump_history(db, today_str(), focus=minutes, pomodoros=pomodoros)


def get_history_row(db, day):
    row = db.execute("SELECT * FROM productivity_history WHERE date=?", (day,)).fetchone()
    if row:
        return dict(row)
    return {"date": day, "tasks_completed": 0, "focus_minutes": 0, "pomodoros": 0}


def compute_streaks(db):
    rows = db.execute("SELECT date FROM productivity_history WHERE tasks_completed > 0 ORDER BY date").fetchall()
    days = [date.fromisoformat(r["date"]) for r in rows]
    day_set = set(days)
    longest = run = 0
    prev = None
    for d in days:
        run = run + 1 if prev and (d - prev).days == 1 else 1
        longest = max(longest, run)
        prev = d
    today = date.today()
    cursor = today if today in day_set else today - timedelta(days=1)
    current = 0
    while cursor in day_set:
        current += 1
        cursor -= timedelta(days=1)
    return {"current": current, "longest": longest, "done_today": today in day_set}


def _series(db, days):
    """Per-day completed tasks and focus minutes for the last `days` days."""
    today = date.today()
    start = today - timedelta(days=days - 1)
    rows = {r["date"]: r for r in db.execute(
        "SELECT * FROM productivity_history WHERE date BETWEEN ? AND ?",
        (start.isoformat(), today.isoformat()))}
    out = []
    for i in range(days):
        d = start + timedelta(days=i)
        r = rows.get(d.isoformat())
        out.append({
            "date": d.isoformat(),
            "label": d.strftime("%a"),
            "completed": r["tasks_completed"] if r else 0,
            "focus": r["focus_minutes"] if r else 0,
            "pomodoros": r["pomodoros"] if r else 0,
        })
    return out


def _counts(db):
    today, now_t = today_str(), now_time_str()
    row = db.execute(
        """SELECT COUNT(*) AS total,
                  SUM(status='completed') AS completed,
                  SUM(status='pending')   AS pending,
                  SUM(status='pending' AND due_date IS NOT NULL AND
                      (due_date < ? OR (due_date = ? AND due_time IS NOT NULL AND due_time < ?))) AS overdue,
                  SUM(status='pending' AND due_date = ?) AS due_today
           FROM tasks WHERE deleted_at IS NULL""",
        (today, today, now_t, today)).fetchone()
    total = row["total"] or 0
    completed = row["completed"] or 0
    return {
        "total": total,
        "completed": completed,
        "pending": row["pending"] or 0,
        "overdue": row["overdue"] or 0,
        "due_today": row["due_today"] or 0,
        "completion_pct": round(completed * 100 / total) if total else 0,
    }


def dashboard_stats(db):
    prefs = get_preferences(db)
    today_row = get_history_row(db, today_str())
    goal = max(1, int(prefs.get("daily_goal") or 5))
    stats = _counts(db)
    stats.update({
        "today": {
            "completed": today_row["tasks_completed"],
            "goal": goal,
            "goal_pct": min(100, round(today_row["tasks_completed"] * 100 / goal)),
            "focus_minutes": today_row["focus_minutes"],
            "pomodoros": today_row["pomodoros"],
        },
        "streak": compute_streaks(db),
        "week": _series(db, 7),
        "recent": list_tasks(db, sort="created_new", limit=5),
        "today_tasks": list_tasks(db, view="myday", status="pending", limit=6),
        # pending tasks with a due date, soonest (or most overdue) first
        "up_next": [t for t in list_tasks(db, status="pending", sort="due_asc", limit=5) if t["due_date"]],
    })
    return stats


def analytics(db, range_name="week"):
    days = 7 if range_name == "week" else 30
    series = _series(db, days)
    today = date.today()
    start = today - timedelta(days=days - 1)
    prev_start = start - timedelta(days=days)
    prev_total = db.execute(
        "SELECT COALESCE(SUM(tasks_completed),0) FROM productivity_history WHERE date >= ? AND date < ?",
        (prev_start.isoformat(), start.isoformat())).fetchone()[0]
    prev_focus = db.execute(
        "SELECT COALESCE(SUM(focus_minutes),0) FROM productivity_history WHERE date >= ? AND date < ?",
        (prev_start.isoformat(), start.isoformat())).fetchone()[0]
    completed = sum(s["completed"] for s in series)
    focus = sum(s["focus"] for s in series)
    pomodoros = sum(s["pomodoros"] for s in series)
    created = db.execute(
        "SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL AND date(created_at) BETWEEN ? AND ?",
        (start.isoformat(), today.isoformat())).fetchone()[0]
    best = max(series, key=lambda s: s["completed"])

    # on-time completion rate (all completed tasks that had a due date)
    on_time = total_due = 0
    for r in db.execute("SELECT due_date, due_time, completed_at FROM tasks "
                        "WHERE deleted_at IS NULL AND status='completed' AND due_date IS NOT NULL AND completed_at IS NOT NULL"):
        total_due += 1
        deadline = f"{r['due_date']} {(r['due_time'] or '23:59')}"
        if r["completed_at"][:16] <= deadline:
            on_time += 1

    weekday_totals = [0] * 7
    for r in db.execute("SELECT date, tasks_completed FROM productivity_history WHERE tasks_completed > 0"):
        weekday_totals[date.fromisoformat(r["date"]).weekday()] += r["tasks_completed"]

    by_category = [
        {"name": r["name"], "color": r["color"], "completed": r["completed"] or 0, "pending": r["pending"] or 0}
        for r in db.execute(
            """SELECT COALESCE(c.name,'Uncategorized') AS name, COALESCE(c.color,'#94a3b8') AS color,
                      SUM(t.status='completed') AS completed, SUM(t.status='pending') AS pending
               FROM tasks t LEFT JOIN categories c ON c.id = t.category_id
               WHERE t.deleted_at IS NULL GROUP BY t.category_id ORDER BY COUNT(*) DESC""")
    ]
    by_priority = {p: 0 for p in ("high", "medium", "low")}
    for r in db.execute("SELECT priority, COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status='pending' GROUP BY priority"):
        by_priority[r["priority"]] = r["n"]

    counts = _counts(db)
    return {
        "range": range_name,
        "days": days,
        "period_start": start.isoformat(),
        "period_end": today.isoformat(),
        "series": series,
        "summary": {
            "completed": completed,
            "previous_completed": prev_total,
            "created": created,
            "focus_minutes": focus,
            "previous_focus_minutes": prev_focus,
            "pomodoros": pomodoros,
            "avg_per_day": round(completed / days, 1),
            "best_day": {"date": best["date"], "label": best["label"], "count": best["completed"]},
            "on_time_rate": round(on_time * 100 / total_due) if total_due else None,
        },
        "streak": compute_streaks(db),
        "weekday_totals": weekday_totals,
        "by_category": by_category,
        "by_priority": by_priority,
        "status": {"completed": counts["completed"], "pending": counts["pending"] - counts["overdue"],
                   "overdue": counts["overdue"]},
        "totals": counts,
    }


# --------------------------------------------------------------------------
# Reminders
# --------------------------------------------------------------------------
def reminder_payload(db):
    settings = get_reminder_settings(db)
    now = datetime.now()
    window_end = now + timedelta(minutes=int(settings["remind_before"]))
    upcoming = []
    candidates = list_tasks(db, status="pending", date_from=now.date().isoformat(),
                            date_to=(now.date() + timedelta(days=2)).isoformat())
    for t in candidates:
        if not t["due_time"]:
            continue
        due_dt = datetime.strptime(f"{t['due_date']} {t['due_time']}", "%Y-%m-%d %H:%M")
        if now <= due_dt <= window_end:
            t["minutes_left"] = int((due_dt - now).total_seconds() // 60)
            upcoming.append(t)
    overdue = list_tasks(db, view="overdue", sort="due_asc")
    due_today = list_tasks(db, view="today", sort="due_asc")
    today_row = get_history_row(db, today_str())
    return {
        "settings": settings,
        "upcoming": upcoming,
        "overdue": overdue,
        "due_today": due_today,
        "summary": {
            "due_today": len(due_today),
            "overdue": len(overdue),
            "completed_today": today_row["tasks_completed"],
            "goal": int(get_pref(db, "daily_goal", "5") or 5),
            "top_tasks": [{"id": t["id"], "title": t["title"], "due_time": t["due_time"], "priority": t["priority"]}
                          for t in due_today[:5]],
        },
        "server_time": now.strftime("%Y-%m-%d %H:%M:%S"),
    }


# --------------------------------------------------------------------------
# CSV export, backup & restore
# --------------------------------------------------------------------------
def _csv_safe(value):
    """Stop spreadsheet apps from running a cell that starts with = + - @."""
    text = "" if value is None else str(value)
    if text[:1] in ("=", "+", "-", "@"):
        return "'" + text
    return text


def export_csv_rows(db):
    header = ["ID", "Title", "Description", "Notes", "Category", "Priority", "Status", "Due Date",
              "Due Time", "Starred", "Recurrence", "Tags", "Subtasks", "Created", "Completed"]
    rows = [header]
    for t in list_tasks(db, sort="created_old"):
        subs = "; ".join(f"[{'x' if s['is_done'] else ' '}] {s['title']}" for s in t["subtasks"])
        rows.append([
            t["id"], _csv_safe(t["title"]), _csv_safe(t["description"]), _csv_safe(t["notes"]),
            _csv_safe(t["category_name"] or ""), t["priority"], t["status"], t["due_date"] or "",
            t["due_time"] or "", "Yes" if t["is_starred"] else "No", t["recurrence"],
            _csv_safe(", ".join(t["tags"])), _csv_safe(subs), t["created_at"], t["completed_at"] or "",
        ])
    return rows


def export_all(db):
    data = {}
    for table in TABLE_ORDER:
        data[table] = [dict(r) for r in db.execute(f"SELECT * FROM {table}")]
    return {"app": "SmartTask", "version": 1, "exported_at": now_str(), "data": data}


def import_all(db, payload):
    """Replace ALL data with the contents of a backup. Raises ValueError for bad files."""
    if not isinstance(payload, dict) or payload.get("app") != "SmartTask" or not isinstance(payload.get("data"), dict):
        raise ValueError("This is not a valid SmartTask backup file.")
    data = payload["data"]
    for table in ("categories", "tasks"):
        if not isinstance(data.get(table), list):
            raise ValueError(f"The backup file is missing the '{table}' section.")
    for table in TABLE_ORDER:
        section = data.get(table, [])
        if not isinstance(section, list) or any(not isinstance(r, dict) for r in section):
            raise ValueError(f"The '{table}' section of the backup file is damaged.")

    for table in reversed(TABLE_ORDER):
        db.execute(f"DELETE FROM {table}")
    for table in TABLE_ORDER:
        columns = {r["name"] for r in db.execute(f"PRAGMA table_info({table})")}
        for row in data.get(table, []):
            keys = [k for k in row if k in columns]
            if not keys:
                continue
            values = [row[k] for k in keys]
            if any(not isinstance(v, (str, int, float, type(None))) for v in values):
                raise ValueError(f"The '{table}' section contains unsupported values.")
            db.execute(f"INSERT INTO {table} ({','.join(keys)}) VALUES ({','.join('?' * len(keys))})", values)
    ensure_defaults(db)
    set_pref(db, "seeded", "1")


def clear_all_data(db):
    """Delete every task, tag and history row (categories and settings stay)."""
    for table in ("task_tags", "subtasks", "tasks", "tags", "productivity_history"):
        db.execute(f"DELETE FROM {table}")


# --------------------------------------------------------------------------
# Sample data (shown on first launch so the dashboard is not empty)
# --------------------------------------------------------------------------
def seed_sample_data(db):
    today = date.today()

    def day(offset):
        return (today + timedelta(days=offset)).isoformat()

    cats = {r["name"]: r["id"] for r in db.execute("SELECT id, name FROM categories")}

    # (title, description, notes, due offset, time, priority, category, starred, my_day,
    #  recurrence, tags, [(subtask, done)], completed offset)
    samples = [
        ("Finish DBMS assignment", "Complete questions 1-10 on normalization and SQL joins.",
         "Submit through the college portal before midnight.", 0, "17:00", "high", "College", 1, 1,
         "none", ["assignment", "dbms"],
         [("Solve normalization problems", 1), ("Write SQL join queries", 0), ("Proofread and upload", 0)], None),
        ("Team meeting - project review", "Walk through the sprint progress with the project team.",
         "Bring the updated progress report.", 0, "15:00", "high", "Projects", 0, 1,
         "none", ["meeting"], [], None),
        ("Buy groceries for the week", "Weekly grocery run.", "", 0, "18:30", "medium", "Shopping", 0, 0,
         "weekly", ["groceries"],
         [("Milk and eggs", 1), ("Vegetables", 1), ("Fruits", 0), ("Rice and flour", 0)], None),
        ("Submit lab record", "Get the Operating Systems lab record signed and submitted.", "", -2, "10:00",
         "high", "College", 0, 0, "none", ["lab"], [], None),
        ("Pay electricity bill", "Pay online before the late fee applies.", "Keep the receipt for records.",
         -1, None, "medium", "Personal", 1, 0, "none", ["bills"], [], None),
        ("Read chapter 5 - Operating Systems", "Process scheduling and deadlocks.", "", 1, "20:00",
         "medium", "College", 0, 0, "none", ["study"], [], None),
        ("Morning workout", "30 minutes of cardio and stretching.", "", 1, "07:00", "medium", "Health", 0, 0,
         "daily", ["fitness"], [], None),
        ("Doctor appointment", "Routine health check-up.", "Carry the previous reports.", 2, "11:30", "high",
         "Health", 1, 0, "none", ["checkup"], [], None),
        ("Prepare project presentation", "Final review presentation for the mini project.", "", 3, "14:00",
         "high", "Projects", 0, 0, "none", ["presentation"],
         [("Design the slides", 0), ("Add screenshots", 0), ("Practice the demo", 0)], None),
        ("Call grandparents", "Weekly catch-up call.", "", 4, "19:00", "low", "Personal", 0, 0, "weekly",
         ["family"], [], None),
        ("Order notebooks and pens", "Stationery for the new semester.", "", 5, None, "low", "Shopping", 0, 0,
         "none", ["stationery"], [], None),
        ("Plan weekend trip", "Pick a place, check the budget and book tickets.", "", 6, None, "low",
         "Personal", 0, 0, "none", ["travel"], [], None),
        ("Update GitHub README", "Add setup steps and screenshots to the project README.", "", 7, None,
         "medium", "Projects", 0, 0, "none", ["github", "docs"], [], None),
        ("Renew library membership", "", "", 10, None, "low", "Other", 0, 0, "none", [], [], None),
        ("Monthly budget review", "Review expenses and plan next month's budget.", "", 12, "10:00", "medium",
         "Personal", 0, 0, "monthly", ["finance"], [], None),
        ("Learn Flask blueprints", "Watch a tutorial and refactor a small project.", "", None, None, "medium",
         "Projects", 1, 0, "none", ["python", "learning"], [], None),
        # ---- completed ----
        ("Morning workout", "30 minutes of cardio and stretching.", "", 0, "07:00", "medium", "Health", 0, 0,
         "daily", ["fitness"], [], 0),
        ("Revise Python notes", "", "", -1, "21:00", "medium", "College", 0, 0, "none", ["study"], [], -1),
        ("Book train tickets", "", "", -2, None, "low", "Personal", 0, 0, "none", ["travel"], [], -2),
        ("Fix login page bug", "Resolve the session timeout issue.", "", -3, "16:00", "high", "Projects", 0, 0,
         "none", ["bug"], [], -3),
        ("Buy vitamins", "", "", -4, None, "low", "Health", 0, 0, "none", [], [], -4),
        ("Weekly planning", "Plan the tasks for the coming week.", "", -5, "09:00", "medium", "Personal", 0, 0,
         "weekly", ["planning"], [], -5),
        ("Email professor about internship", "", "", -6, "12:00", "high", "College", 1, 0, "none",
         ["internship"], [], -6),
    ]

    now = datetime.now()
    history_extra = defaultdict(int)
    for i, s in enumerate(samples):
        (title, desc, notes, due_off, due_time, prio, cat, star, my_day, rec, tags, subs, done_off) = s
        created = (now - timedelta(hours=i * 3 + 1)).strftime("%Y-%m-%d %H:%M:%S")
        due_date = day(due_off) if due_off is not None else None
        completed_at = None
        status = "pending"
        if done_off is not None:
            status = "completed"
            completed_at = f"{day(done_off)} 1{(i % 8) + 1}:{(i * 7) % 60:02d}:00"
            history_extra[day(done_off)] += 1
        cur = db.execute(
            """INSERT INTO tasks (title, description, notes, due_date, due_time, priority, category_id, status,
                                  is_starred, my_day_date, recurrence, recurrence_spawned, created_at, updated_at,
                                  completed_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (title, desc, notes, due_date, due_time, prio, cats.get(cat), status, star,
             day(0) if my_day else None, rec, 1 if (status == "completed" and rec != "none") else 0,
             created, created, completed_at),
        )
        task_id = cur.lastrowid
        set_task_tags(db, task_id, tags)
        for pos, (sub_title, sub_done) in enumerate(subs):
            db.execute("INSERT INTO subtasks (task_id, title, is_done, position) VALUES (?,?,?,?)",
                       (task_id, sub_title, sub_done, pos))

    # 4 weeks of productivity history so the charts and streak look alive
    completed_pattern = [3, 5, 2, 4, 6, 1, 0, 4, 3, 5, 2, 3, 4, 0, 2, 5, 4, 3, 6, 2, 1, 4, 5, 3, 2, 4, 3, 5]
    focus_pattern = [50, 75, 25, 100, 125, 0, 0, 75, 50, 100, 25, 50, 75, 0, 25, 100, 75, 50, 125, 25, 0, 75,
                     100, 50, 25, 75, 50, 100]
    for i in range(28):
        d = day(-(28 - i))
        focus = focus_pattern[i]
        db.execute(
            "INSERT OR REPLACE INTO productivity_history (date, tasks_completed, focus_minutes, pomodoros) VALUES (?,?,?,?)",
            (d, completed_pattern[i] + history_extra.get(d, 0), focus, focus // 25),
        )
    # today: tasks completed so far plus a little focus time already logged
    bump_history(db, day(0), completed=history_extra.get(day(0), 0), focus=25, pomodoros=1)


# --------------------------------------------------------------------------
# Sidebar counters
# --------------------------------------------------------------------------
def nav_counts(db):
    today = today_str()
    row = db.execute(
        """SELECT SUM(status='pending')                                           AS tasks,
                  SUM(status='completed')                                         AS completed,
                  SUM(status='pending' AND due_date > ?)                          AS upcoming,
                  SUM(status='pending' AND is_starred = 1)                        AS important,
                  SUM(status='pending' AND (my_day_date = ? OR due_date = ?))     AS myday
           FROM tasks WHERE deleted_at IS NULL""",
        (today, today, today)).fetchone()
    trash = db.execute("SELECT COUNT(*) FROM tasks WHERE deleted_at IS NOT NULL").fetchone()[0]
    sql, args = _overdue_sql()
    overdue = db.execute(f"SELECT COUNT(*) FROM tasks t WHERE t.deleted_at IS NULL AND {sql}", args).fetchone()[0]
    return {
        "tasks": row["tasks"] or 0, "completed": row["completed"] or 0,
        "upcoming": row["upcoming"] or 0, "important": row["important"] or 0,
        "myday": row["myday"] or 0, "trash": trash, "overdue": overdue,
    }
