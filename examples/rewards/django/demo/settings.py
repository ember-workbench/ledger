"""The settings of the Django demo. The database is SQLite: DEMO_DATABASE, or tmp/demo.sqlite3."""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

SECRET_KEY = os.environ.get("SECRET_KEY", "rewards-demo")
DEBUG = False
USE_TZ = True
ALLOWED_HOSTS = ["*"]
INSTALLED_APPS = ["scribe_django", "ledger_django", "demo"]
MIDDLEWARE = ["demo.users.DemoMiddleware"]
ROOT_URLCONF = "demo.urls"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": os.environ.get("DEMO_DATABASE", str(ROOT / "tmp" / "demo.sqlite3")),
        "OPTIONS": {"transaction_mode": "IMMEDIATE", "timeout": 20},
    }
}
LOGGING = {
    "version": 1,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": os.environ.get("LOG_LEVEL", "WARNING")},
}

SCRIBE = {"ACTOR": "demo.users.actor"}
LEDGER = {
    "HANDLERS": ["rewards.AccountHandler", "rewards.TransferHandler"],
    "PRESENTERS": ["demo.policies.PRESENTER"],
    "VIEWS": [
        "rewards.BalancesView",
        "rewards.StatementView",
        "rewards.ExpiringLotsView",
        "rewards.LiabilityView",
    ],
    "PROCESSES": ["rewards.TransferProcess"],
    "CLOCKS": ["rewards.ExpiryClock"],
    "CLOCK": "demo.clock.now",
    "INSPECT_ALLOWED": "demo.users.inspect_allowed",
}
