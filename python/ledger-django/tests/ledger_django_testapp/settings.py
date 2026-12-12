"""The settings of the tests. SQLite always; PostgreSQL and MySQL when their URLs are set."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

SECRET_KEY = "ledger-tests"
USE_TZ = True
DEBUG = False
ALLOWED_HOSTS = ["testserver"]
INSTALLED_APPS = ["scribe_django", "ledger_django", "ledger_django_testapp"]
MIDDLEWARE = ["ledger_django_testapp.support.UserHeaderMiddleware"]
ROOT_URLCONF = "ledger_django_testapp.urls"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"


def _database(url: str, engine: str) -> dict[str, Any]:
    parts = urlparse(url)
    return {
        "ENGINE": engine,
        "NAME": parts.path.lstrip("/"),
        "USER": unquote(parts.username or ""),
        "PASSWORD": unquote(parts.password or ""),
        "HOST": parts.hostname or "",
        "PORT": str(parts.port or ""),
    }


DATABASES: dict[str, dict[str, Any]] = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": str(Path(tempfile.mkdtemp(prefix="ledger-django-")) / "test.sqlite3"),
        "OPTIONS": {"transaction_mode": "IMMEDIATE", "timeout": 20},
    }
}
if os.environ.get("LEDGER_DATABASE_URL"):
    DATABASES["postgres"] = _database(os.environ["LEDGER_DATABASE_URL"], "django.db.backends.postgresql")
if os.environ.get("LEDGER_MYSQL_URL"):
    DATABASES["mysql"] = _database(os.environ["LEDGER_MYSQL_URL"], "django.db.backends.mysql")
    DATABASES["mysql"]["OPTIONS"] = {"charset": "utf8mb4"}

SCRIBE = {"ACTOR": "ledger_django_testapp.support.actor"}
LEDGER = {
    "HANDLERS": ["ledger_core.conformance.points.PointsHandler"],
    "PRESENTERS": ["ledger_core.conformance.points.PRESENTER"],
    "VIEWS": ["ledger_django_testapp.views.Balances"],
    "PUBLISHER": "ledger_django_testapp.support.PUBLISHER",
    "INSPECT_ALLOWED": "ledger_django_testapp.support.inspect_allowed",
}
