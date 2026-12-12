"""Lists the streams of a category."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Lists the streams of a category: manage.py ledger_streams account"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("category", help="The category, for example account or account:command.")

    def handle(self, *args: Any, **options: Any) -> None:
        finish(tools(self).streams(options["category"]))
