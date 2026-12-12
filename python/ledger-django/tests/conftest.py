"""Sets up Django for the tests, and makes the tables in each database of the settings."""

from __future__ import annotations

import os
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "ledger_django_testapp.settings")

import django  # noqa: E402

django.setup()

from django.core.management import call_command  # noqa: E402
from django.db import connections  # noqa: E402

ALIASES = list(connections.settings)


def _reset(alias: str) -> None:
    """Removes the tables of the Ledger app, so the migration makes them again. PostgreSQL and
    MySQL are shared with the Ruby and Node tests."""
    connection = connections[alias]
    tables = connection.introspection.table_names()
    with connection.cursor() as cursor:
        for table in ("ledger_messages", "ledger_messages_locks"):
            if table in tables:
                cursor.execute(f"DROP TABLE {connection.ops.quote_name(table)}")
        if "django_migrations" in tables:
            cursor.execute("DELETE FROM django_migrations WHERE app = %s", ["ledger_django"])


@pytest.fixture(scope="session", autouse=True)
def databases() -> Iterator[list[str]]:
    for alias in ALIASES:
        _reset(alias)
        call_command("migrate", "ledger_django", database=alias, verbosity=0)
    call_command("migrate", database="default", run_syncdb=True, verbosity=0)
    yield ALIASES
    connections.close_all()
