"""Prints the messages of a stream or a category as JSON lines."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Prints the messages of a stream, or of a category, as JSON lines: manage.py ledger_read account-1"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("name", help="A stream name, or a category (a name with no '-').")
        parser.add_argument("--position", type=int, help="The first position (a global position for a category).")
        parser.add_argument("--limit", type=int, default=100, help="The most messages to print.")

    def handle(self, *args: Any, **options: Any) -> None:
        finish(tools(self).read(options["name"], position=options["position"], limit=options["limit"]))
