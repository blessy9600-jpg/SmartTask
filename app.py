"""
SmartTask - Personal Productivity Manager
=========================================
Flask application: page routes + JSON API.

Run it with:   python app.py
Then open:     http://127.0.0.1:5000
"""
import csv
import io
import json
import logging
import os
import re
import sqlite3
import threading
import webbrowser
from datetime import date, datetime

from flask import Flask, Response, jsonify, render_template, request
from werkzeug.exceptions import HTTPException

import database as dbm
from config import Config

log = logging.getLogger("smarttask")

PRIORITIES = ("high", "medium", "low")
RECURRENCES = ("none", "daily", "weekdays", "weekly", "monthly")
ACCENTS = ("indigo", "violet", "blue", "emerald", "rose", "amber")
THEMES = ("light", "dark", "system")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
ICON_RE = re.compile(r"^fa-[a-z0-9-]{1,30}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------
def ok(status=200, **data):
    payload = {"ok": True}
    payload.update(data)
    return jsonify(payload), status


def fail(message, status=400, **extra):
    payload = {"ok": False, "error": message}
    payload.update(extra)
    return jsonify(payload), status


def to_bool(value):
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return bool(value)


def to_int(value, default=None):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def parse_date(value):
    """Return an ISO date string, or None for empty. Raises ValueError if invalid."""
    if value in (None, ""):
        return None
    if not isinstance(value, str):
        raise ValueError("Invalid date.")
    parsed = date.fromisoformat(value.strip())
    if not 1970 <= parsed.year <= 2100:
        raise ValueError("Year must be between 1970 and 2100.")
    return parsed.isoformat()


def get_json_body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else None


# --------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------
def clean_tags(raw):
    if isinstance(raw, str):
        raw = raw.split(",")
    if not isinstance(raw, list):
        return [], None
    tags, seen = [], set()
    for item in raw:
        if not isinstance(item, str):
            continue
        name = re.sub(r"\s+", "-", item.strip().lstrip("#").strip().lower())
        if not name or name in seen:
            continue
        if len(name) > 30:
            return [], "Each tag can have at most 30 characters."
        seen.add(name)
        tags.append(name)
    if len(tags) > 10:
        return [], "You can add at most 10 tags."
    return tags, None


def clean_subtasks(raw):
    if raw is None:
        return [], None
    if not isinstance(raw, list):
        return [], "Subtasks must be a list."
    out = []
    for item in raw:
        if isinstance(item, str):
            item = {"title": item}
        if not isinstance(item, dict):
            continue
        title = str(item.get("title", "")).strip()
        if not title:
            continue
        if len(title) > 120:
            return [], "Each subtask can have at most 120 characters."
        out.append({"id": to_int(item.get("id")), "title": title, "is_done": to_bool(item.get("is_done", False))})
    if len(out) > 30:
        return [], "You can add at most 30 subtasks."
    return out, None


def validate_task(db, payload):
    """Validate the task form. Returns (clean_data, errors)."""
    errors = {}
    data = {}

    title = re.sub(r"\s+", " ", str(payload.get("title", "") or "")).strip()
    if not title:
        errors["title"] = "Please enter a task title."
    elif len(title) > 120:
        errors["title"] = "The title can have at most 120 characters."
    data["title"] = title

    description = str(payload.get("description", "") or "").strip()
    if len(description) > 2000:
        errors["description"] = "The description can have at most 2000 characters."
    data["description"] = description

    notes = str(payload.get("notes", "") or "").strip()
    if len(notes) > 5000:
        errors["notes"] = "Notes can have at most 5000 characters."
    data["notes"] = notes

    try:
        data["due_date"] = parse_date(payload.get("due_date"))
    except ValueError:
        data["due_date"] = None
        errors["due_date"] = "Please enter a valid due date."

    due_time = payload.get("due_time") or None
    if due_time is not None:
        due_time = str(due_time).strip()
        if not TIME_RE.match(due_time):
            errors["due_time"] = "Please enter a valid time (HH:MM)."
        elif not data["due_date"] and "due_date" not in errors:
            errors["due_time"] = "Choose a due date before setting a time."
    data["due_time"] = due_time if "due_time" not in errors else None

    priority = str(payload.get("priority") or "medium").lower()
    if priority not in PRIORITIES:
        errors["priority"] = "Priority must be High, Medium or Low."
        priority = "medium"
    data["priority"] = priority

    category_id = to_int(payload.get("category_id"))
    if category_id is None:
        category_id = dbm.default_category_id(db)
    elif not dbm.get_category(db, category_id):
        errors["category_id"] = "That category does not exist."
    data["category_id"] = category_id

    recurrence = str(payload.get("recurrence") or "none").lower()
    if recurrence not in RECURRENCES:
        errors["recurrence"] = "Invalid repeat option."
        recurrence = "none"
    if recurrence != "none" and not data["due_date"] and "due_date" not in errors:
        errors["recurrence"] = "Recurring tasks need a due date."
    data["recurrence"] = recurrence

    tags, tag_error = clean_tags(payload.get("tags", []))
    if tag_error:
        errors["tags"] = tag_error
    data["tags"] = tags

    subtasks, sub_error = clean_subtasks(payload.get("subtasks", []))
    if sub_error:
        errors["subtasks"] = sub_error
    data["subtasks"] = subtasks

    data["is_starred"] = to_bool(payload.get("is_starred", False))
    data["in_my_day"] = to_bool(payload.get("in_my_day", False))
    return data, errors


def validate_category(db, payload, exclude_id=None):
    errors, data = {}, {}
    name = re.sub(r"\s+", " ", str(payload.get("name", "") or "")).strip()
    if not name:
        errors["name"] = "Please enter a category name."
    elif len(name) > 30:
        errors["name"] = "The name can have at most 30 characters."
    elif dbm.category_name_taken(db, name, exclude_id):
        errors["name"] = "A category with this name already exists."
    data["name"] = name
    color = str(payload.get("color") or "#6366f1")
    if not COLOR_RE.match(color):
        errors["color"] = "Choose a valid colour."
    data["color"] = color
    icon = str(payload.get("icon") or "fa-folder")
    if not ICON_RE.match(icon):
        errors["icon"] = "Choose a valid icon."
    data["icon"] = icon
    return data, errors


def validate_preferences(payload):
    clean, errors = {}, {}
    for key, value in payload.items():
        if key == "user_name":
            value = str(value or "").strip()
            if not value or len(value) > 40:
                errors[key] = "Name must be 1 to 40 characters."
            clean[key] = value
        elif key == "user_email":
            value = str(value or "").strip()
            if value and (len(value) > 100 or not EMAIL_RE.match(value)):
                errors[key] = "Please enter a valid email address."
            clean[key] = value
        elif key == "theme":
            if value not in THEMES:
                errors[key] = "Invalid theme."
            clean[key] = value
        elif key == "accent":
            if value not in ACCENTS:
                errors[key] = "Invalid colour theme."
            clean[key] = value
        elif key == "week_start":
            if value not in ("monday", "sunday"):
                errors[key] = "Week must start on Monday or Sunday."
            clean[key] = value
        elif key in ("daily_goal", "focus_minutes", "short_break_minutes", "long_break_minutes", "long_break_every"):
            limits = {"daily_goal": (1, 50), "focus_minutes": (1, 180), "short_break_minutes": (1, 60),
                      "long_break_minutes": (1, 90), "long_break_every": (2, 10)}[key]
            number = to_int(value)
            if number is None or not limits[0] <= number <= limits[1]:
                errors[key] = f"Enter a number between {limits[0]} and {limits[1]}."
            clean[key] = str(number)
        elif key in ("auto_start_breaks", "sound_enabled"):
            clean[key] = "1" if to_bool(value) else "0"
    return clean, errors


def validate_reminder_settings(payload, current):
    errors = {}
    data = dict(current)
    for key in ("enabled", "overdue_alerts", "daily_summary", "browser_notifications"):
        if key in payload:
            data[key] = to_bool(payload[key])
    if "remind_before" in payload:
        minutes = to_int(payload["remind_before"])
        if minutes is None or not 1 <= minutes <= 1440:
            errors["remind_before"] = "Choose between 1 and 1440 minutes."
        else:
            data["remind_before"] = minutes
    if "summary_time" in payload:
        value = str(payload["summary_time"] or "")
        if not TIME_RE.match(value):
            errors["summary_time"] = "Please enter a valid time (HH:MM)."
        else:
            data["summary_time"] = value
    return data, errors


# --------------------------------------------------------------------------
# App factory
# --------------------------------------------------------------------------
def create_app():
    app = Flask(__name__)
    app.config.from_object(Config)
    app.json.sort_keys = False
    dbm.init_db(app)
    register_hooks(app)
    register_pages(app)
    register_api(app)
    return app


def register_hooks(app):
    @app.before_request
    def protect_api():
        # Every write request from the app sends this header. Other websites
        # cannot add it, which protects your local data from cross-site requests.
        if (request.path.startswith("/api/") and request.method in ("POST", "PUT", "PATCH", "DELETE")
                and request.headers.get("X-Requested-With") != "SmartTask"):
            return fail("Request rejected.", 403)

    @app.after_request
    def no_cache_api(response):
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.context_processor
    def inject_globals():
        db = dbm.get_db()
        prefs = dbm.get_preferences(db)
        categories = dbm.list_categories(db)
        counts = dbm.nav_counts(db)
        boot = {
            "today": dbm.today_str(),
            "prefs": prefs,
            "categories": categories,
            "reminders": dbm.get_reminder_settings(db),
            "counts": counts,
        }
        return {"prefs": prefs, "categories": categories, "counts": counts, "boot": boot}

    @app.errorhandler(sqlite3.Error)
    def handle_db_error(error):
        log.exception("Database error: %s", error)
        if request.path.startswith("/api/"):
            return fail("A database error occurred. Please try again.", 500)
        return render_error(500, "Database error", "Something went wrong while accessing the database.")

    @app.errorhandler(HTTPException)
    def handle_http_error(error):
        if request.path.startswith("/api/"):
            messages = {404: "Not found.", 405: "Method not allowed.", 413: "The file is too large (limit 10 MB)."}
            return fail(messages.get(error.code, error.description), error.code)
        return render_error(error.code, error.name, error.description)

    @app.errorhandler(Exception)
    def handle_unexpected(error):
        log.exception("Unexpected error: %s", error)
        if request.path.startswith("/api/"):
            return fail("Something went wrong on the server.", 500)
        return render_error(500, "Server error", "Something unexpected happened.")


def render_error(code, title, message):
    try:
        return render_template("error.html", page="error", title=title, code=code, message=message), code
    except Exception:  # last resort if even the template fails
        return f"<h1>{code} {title}</h1><p>{message}</p>", code


# --------------------------------------------------------------------------
# Pages
# --------------------------------------------------------------------------
def register_pages(app):
    pages = [
        ("/", "dashboard", "dashboard.html", "Dashboard"),
        ("/tasks", "tasks", "tasks.html", "My Tasks"),
        ("/my-day", "myday", "myday.html", "My Day"),
        ("/upcoming", "upcoming", "upcoming.html", "Upcoming Tasks"),
        ("/calendar", "calendar", "calendar.html", "Calendar"),
        ("/important", "important", "important.html", "Important Tasks"),
        ("/completed", "completed", "completed.html", "Completed Tasks"),
        ("/analytics", "analytics", "analytics.html", "Productivity Analytics"),
        ("/settings", "settings", "settings.html", "Settings"),
        ("/trash", "trash", "trash.html", "Recently Deleted"),
    ]
    for rule, name, template, title in pages:
        def view(template=template, name=name, title=title):
            return render_template(template, page=name, title=title)
        app.add_url_rule(rule, endpoint=f"page_{name}", view_func=view)


# --------------------------------------------------------------------------
# JSON API
# --------------------------------------------------------------------------
def register_api(app):
    # ------------------------------ tasks ------------------------------
    @app.get("/api/tasks")
    def api_list_tasks():
        db = dbm.get_db()
        args = request.args
        date_from, date_to = args.get("from"), args.get("to")
        try:
            date_from = parse_date(date_from)
            date_to = parse_date(date_to)
        except ValueError:
            return fail("Invalid date range.")
        tasks = dbm.list_tasks(
            db,
            view=args.get("view", "all"),
            status=args.get("status"),
            priority=args.get("priority"),
            category_id=to_int(args.get("category_id")),
            search=(args.get("search") or "").strip()[:100] or None,
            date_filter=args.get("date_filter"),
            date_from=date_from,
            date_to=date_to,
            tag=(args.get("tag") or "").strip() or None,
            sort=args.get("sort"),
            limit=to_int(args.get("limit")),
        )
        return ok(tasks=tasks, count=len(tasks))

    @app.post("/api/tasks")
    def api_create_task():
        db = dbm.get_db()
        payload = get_json_body()
        if payload is None:
            return fail("Invalid request.")
        data, errors = validate_task(db, payload)
        if errors:
            return fail("Please fix the highlighted fields.", errors=errors)
        if dbm.find_duplicate(db, data["title"], data["due_date"], data["category_id"]):
            msg = "A pending task with the same title, date and category already exists."
            return fail(msg, 409, errors={"title": msg})
        with db:
            task_id = dbm.create_task(db, data)
        return ok(201, task=dbm.get_task(db, task_id), message="Task created.")

    @app.get("/api/tasks/<int:task_id>")
    def api_get_task(task_id):
        task = dbm.get_task(dbm.get_db(), task_id)
        if not task:
            return fail("Task not found.", 404)
        return ok(task=task)

    @app.put("/api/tasks/<int:task_id>")
    def api_update_task(task_id):
        db = dbm.get_db()
        if not dbm.get_task(db, task_id):
            return fail("Task not found.", 404)
        payload = get_json_body()
        if payload is None:
            return fail("Invalid request.")
        data, errors = validate_task(db, payload)
        if errors:
            return fail("Please fix the highlighted fields.", errors=errors)
        if dbm.find_duplicate(db, data["title"], data["due_date"], data["category_id"], exclude_id=task_id):
            msg = "A pending task with the same title, date and category already exists."
            return fail(msg, 409, errors={"title": msg})
        with db:
            dbm.update_task(db, task_id, data)
        return ok(task=dbm.get_task(db, task_id), message="Task updated.")

    @app.delete("/api/tasks/<int:task_id>")
    def api_delete_task(task_id):
        db = dbm.get_db()
        with db:
            deleted = dbm.soft_delete_task(db, task_id)
        if not deleted:
            return fail("Task not found.", 404)
        return ok(message="Task moved to Recently Deleted.", id=task_id)

    @app.post("/api/tasks/<int:task_id>/toggle")
    def api_toggle_task(task_id):
        db = dbm.get_db()
        with db:
            task, next_task = dbm.toggle_complete(db, task_id)
        if not task:
            return fail("Task not found.", 404)
        return ok(task=task, next_task=next_task)

    @app.post("/api/tasks/<int:task_id>/star")
    def api_star_task(task_id):
        db = dbm.get_db()
        with db:
            changed = dbm.toggle_star(db, task_id)
        if not changed:
            return fail("Task not found.", 404)
        return ok(task=dbm.get_task(db, task_id))

    @app.post("/api/tasks/<int:task_id>/myday")
    def api_myday_task(task_id):
        db = dbm.get_db()
        with db:
            changed = dbm.toggle_my_day(db, task_id)
        if not changed:
            return fail("Task not found.", 404)
        return ok(task=dbm.get_task(db, task_id))

    @app.post("/api/tasks/<int:task_id>/restore")
    def api_restore_task(task_id):
        db = dbm.get_db()
        with db:
            restored = dbm.restore_task(db, task_id)
        if not restored:
            return fail("Task not found in Recently Deleted.", 404)
        return ok(task=dbm.get_task(db, task_id), message="Task restored.")

    @app.delete("/api/tasks/<int:task_id>/purge")
    def api_purge_task(task_id):
        db = dbm.get_db()
        with db:
            purged = dbm.purge_task(db, task_id)
        if not purged:
            return fail("Task not found in Recently Deleted.", 404)
        return ok(message="Task permanently deleted.")

    @app.post("/api/tasks/clear-completed")
    def api_clear_completed():
        db = dbm.get_db()
        with db:
            n = dbm.clear_completed(db)
        return ok(count=n, message=f"{n} completed task{'s' if n != 1 else ''} moved to Recently Deleted.")

    # ------------------------------ subtasks ------------------------------
    @app.post("/api/tasks/<int:task_id>/subtasks")
    def api_add_subtask(task_id):
        db = dbm.get_db()
        if not dbm.get_task(db, task_id):
            return fail("Task not found.", 404)
        payload = get_json_body() or {}
        title = str(payload.get("title", "")).strip()
        if not title:
            return fail("Please enter a subtask.", errors={"title": "Please enter a subtask."})
        if len(title) > 120:
            return fail("A subtask can have at most 120 characters.")
        if len(dbm.get_task(db, task_id)["subtasks"]) >= 30:
            return fail("You can add at most 30 subtasks.")
        with db:
            dbm.add_subtask(db, task_id, title)
        return ok(201, task=dbm.get_task(db, task_id))

    @app.put("/api/subtasks/<int:subtask_id>")
    def api_update_subtask(subtask_id):
        db = dbm.get_db()
        sub = dbm.get_subtask(db, subtask_id)
        if not sub:
            return fail("Subtask not found.", 404)
        payload = get_json_body() or {}
        title = str(payload.get("title", sub["title"])).strip()
        if not title or len(title) > 120:
            return fail("A subtask needs 1 to 120 characters.")
        is_done = to_bool(payload.get("is_done", sub["is_done"]))
        with db:
            db.execute("UPDATE subtasks SET title=?, is_done=? WHERE id=?", (title, int(is_done), subtask_id))
        return ok(task=dbm.get_task(db, sub["task_id"], include_deleted=True))

    @app.delete("/api/subtasks/<int:subtask_id>")
    def api_delete_subtask(subtask_id):
        db = dbm.get_db()
        sub = dbm.get_subtask(db, subtask_id)
        if not sub:
            return fail("Subtask not found.", 404)
        with db:
            db.execute("DELETE FROM subtasks WHERE id=?", (subtask_id,))
        return ok(task=dbm.get_task(db, sub["task_id"], include_deleted=True))

    # ------------------------------ trash ------------------------------
    @app.get("/api/trash")
    def api_trash():
        db = dbm.get_db()
        with db:
            dbm.purge_old_trash(db)
        return ok(tasks=dbm.list_trash(db), retention_days=dbm.TRASH_RETENTION_DAYS)

    @app.delete("/api/trash")
    def api_empty_trash():
        db = dbm.get_db()
        with db:
            n = dbm.empty_trash(db)
        return ok(count=n, message="Recently Deleted is now empty.")

    # ------------------------------ categories ------------------------------
    @app.get("/api/categories")
    def api_categories():
        return ok(categories=dbm.list_categories(dbm.get_db()))

    @app.post("/api/categories")
    def api_create_category():
        db = dbm.get_db()
        payload = get_json_body()
        if payload is None:
            return fail("Invalid request.")
        data, errors = validate_category(db, payload)
        if errors:
            return fail("Please fix the highlighted fields.", errors=errors)
        with db:
            dbm.create_category(db, data["name"], data["color"], data["icon"])
        return ok(201, categories=dbm.list_categories(db), message="Category created.")

    @app.put("/api/categories/<int:category_id>")
    def api_update_category(category_id):
        db = dbm.get_db()
        category = dbm.get_category(db, category_id)
        if not category:
            return fail("Category not found.", 404)
        if category["is_default"]:
            return fail("Default categories cannot be edited.", 403)
        payload = get_json_body()
        if payload is None:
            return fail("Invalid request.")
        data, errors = validate_category(db, payload, exclude_id=category_id)
        if errors:
            return fail("Please fix the highlighted fields.", errors=errors)
        with db:
            dbm.update_category(db, category_id, data["name"], data["color"], data["icon"])
        return ok(categories=dbm.list_categories(db), message="Category updated.")

    @app.delete("/api/categories/<int:category_id>")
    def api_delete_category(category_id):
        db = dbm.get_db()
        category = dbm.get_category(db, category_id)
        if not category:
            return fail("Category not found.", 404)
        if category["is_default"]:
            return fail("Default categories cannot be deleted.", 403)
        with db:
            dbm.delete_category(db, category_id)
        return ok(categories=dbm.list_categories(db), message="Category deleted. Its tasks were moved to Other.")

    # ------------------------------ tags / counts ------------------------------
    @app.get("/api/tags")
    def api_tags():
        return ok(tags=dbm.list_tags(dbm.get_db()))

    @app.get("/api/counts")
    def api_counts():
        db = dbm.get_db()
        return ok(counts=dbm.nav_counts(db), categories=dbm.list_categories(db))

    # ------------------------------ statistics ------------------------------
    @app.get("/api/stats/dashboard")
    def api_dashboard():
        return ok(stats=dbm.dashboard_stats(dbm.get_db()))

    @app.get("/api/stats/analytics")
    def api_analytics():
        range_name = request.args.get("range", "week")
        if range_name not in ("week", "month"):
            return fail("Range must be 'week' or 'month'.")
        return ok(analytics=dbm.analytics(dbm.get_db(), range_name))

    @app.get("/api/focus")
    def api_focus_today():
        return ok(today=dbm.get_history_row(dbm.get_db(), dbm.today_str()))

    @app.post("/api/focus")
    def api_focus():
        db = dbm.get_db()
        payload = get_json_body() or {}
        minutes = to_int(payload.get("minutes"))
        if minutes is None or not 1 <= minutes <= 240:
            return fail("Focus minutes must be between 1 and 240.")
        with db:
            dbm.log_focus(db, minutes, 1)
        return ok(today=dbm.get_history_row(db, dbm.today_str()), message="Focus session saved.")

    # ------------------------------ preferences & reminders ------------------------------
    @app.get("/api/preferences")
    def api_get_preferences():
        return ok(preferences=dbm.get_preferences(dbm.get_db()))

    @app.put("/api/preferences")
    def api_save_preferences():
        db = dbm.get_db()
        payload = get_json_body()
        if payload is None:
            return fail("Invalid request.")
        clean, errors = validate_preferences(payload)
        if errors:
            return fail("Please fix the highlighted fields.", errors=errors)
        with db:
            for key, value in clean.items():
                dbm.set_pref(db, key, value)
        return ok(preferences=dbm.get_preferences(db), message="Settings saved.")

    @app.get("/api/reminder-settings")
    def api_get_reminder_settings():
        return ok(settings=dbm.get_reminder_settings(dbm.get_db()))

    @app.put("/api/reminder-settings")
    def api_save_reminder_settings():
        db = dbm.get_db()
        payload = get_json_body()
        if payload is None:
            return fail("Invalid request.")
        data, errors = validate_reminder_settings(payload, dbm.get_reminder_settings(db))
        if errors:
            return fail("Please fix the highlighted fields.", errors=errors)
        with db:
            dbm.save_reminder_settings(db, data)
        return ok(settings=dbm.get_reminder_settings(db), message="Reminder settings saved.")

    @app.get("/api/reminders")
    def api_reminders():
        return ok(**dbm.reminder_payload(dbm.get_db()))

    # ------------------------------ export / backup / restore ------------------------------
    @app.get("/api/export/csv")
    def api_export_csv():
        buffer = io.StringIO()
        csv.writer(buffer).writerows(dbm.export_csv_rows(dbm.get_db()))
        filename = f"smarttask-tasks-{datetime.now():%Y%m%d}.csv"
        return Response("\ufeff" + buffer.getvalue(), mimetype="text/csv; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="{filename}"'})

    @app.get("/api/backup")
    def api_backup():
        payload = json.dumps(dbm.export_all(dbm.get_db()), indent=2)
        filename = f"smarttask-backup-{datetime.now():%Y%m%d-%H%M}.json"
        return Response(payload, mimetype="application/json",
                        headers={"Content-Disposition": f'attachment; filename="{filename}"'})

    @app.post("/api/restore")
    def api_restore():
        db = dbm.get_db()
        upload = request.files.get("file")
        if upload is None or not upload.filename:
            return fail("Please choose a backup file first.")
        try:
            payload = json.loads(upload.read().decode("utf-8-sig"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return fail("That file is not a valid SmartTask backup (it could not be read as JSON).")
        try:
            with db:
                dbm.import_all(db, payload)
        except ValueError as error:
            return fail(str(error))
        except sqlite3.IntegrityError:
            return fail("The backup file contains inconsistent data, so nothing was changed.")
        return ok(message="Backup restored successfully.")

    @app.post("/api/data/sample")
    def api_load_sample():
        db = dbm.get_db()
        with db:
            dbm.seed_sample_data(db)
        return ok(message="Sample tasks added.")

    @app.post("/api/data/clear")
    def api_clear_data():
        db = dbm.get_db()
        with db:
            dbm.clear_all_data(db)
        return ok(message="All tasks and history were deleted.")


# --------------------------------------------------------------------------
# Entry point
# --------------------------------------------------------------------------
app = create_app()

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    cfg = Config
    # With the debug reloader, only open the browser from the child process (once).
    if cfg.OPEN_BROWSER and (not cfg.DEBUG or os.environ.get("WERKZEUG_RUN_MAIN") == "true"):
        threading.Timer(1.2, lambda: webbrowser.open(f"http://{cfg.HOST}:{cfg.PORT}")).start()
    if not cfg.DEBUG or os.environ.get("WERKZEUG_RUN_MAIN") == "true":
        print(f"\n  SmartTask is running at  http://{cfg.HOST}:{cfg.PORT}\n  Press CTRL+C to stop.\n")
    app.run(host=cfg.HOST, port=cfg.PORT, debug=cfg.DEBUG)
