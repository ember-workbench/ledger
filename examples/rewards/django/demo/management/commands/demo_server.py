"""Starts the demo: makes the tables, rebuilds the views, starts the host thread, and serves
HTTP with runserver. `uv run python manage.py demo_server 8000`."""

from __future__ import annotations

from typing import Any

from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandParser

from demo import host


class Command(BaseCommand):
    help = "Starts the rewards demo server."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("addrport", nargs="?", default="8000")

    def handle(self, *args: Any, **options: Any) -> None:
        call_command("migrate", verbosity=0)
        host.rebuild_views()
        host.start()
        call_command("runserver", options["addrport"], use_reloader=False)
