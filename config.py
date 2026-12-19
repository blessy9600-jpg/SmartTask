"""
SmartTask configuration.

All settings live here so they are easy to find and change.
You can also override most of them with environment variables.
"""
import os

BASE_DIR = os.path.abspath(os.path.dirname(__file__))


def _env_bool(name, default):
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


class Config:
    # Used by Flask to sign cookies/flash messages. Change it for real deployments.
    SECRET_KEY = os.environ.get("SECRET_KEY", "smarttask-local-dev-key")

    # Where the SQLite database file is stored (created automatically).
    DATABASE_PATH = os.environ.get(
        "SMARTTASK_DB", os.path.join(BASE_DIR, "database", "smarttask.db")
    )

    # Server settings
    HOST = os.environ.get("SMARTTASK_HOST", "127.0.0.1")
    PORT = int(os.environ.get("SMARTTASK_PORT", "5000"))
    DEBUG = _env_bool("SMARTTASK_DEBUG", True)

    # Open the browser automatically when you run `python app.py`
    OPEN_BROWSER = _env_bool("SMARTTASK_OPEN_BROWSER", True)

    # Maximum upload size (used when restoring a backup file): 10 MB
    MAX_CONTENT_LENGTH = 10 * 1024 * 1024

    JSON_SORT_KEYS = False
