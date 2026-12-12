"""Makes the store ignore the snapshots of a category, or of one entity."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Makes the store ignore the snapshots of a category, or of one entity: manage.py ledger_snapshots_drop account 1"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("category", help="The category of the entities.")
        parser.add_argument("id", nargs="?", help="The ID of one entity.")

    def handle(self, *args: Any, **options: Any) -> None:
        finish(tools(self).drop_snapshots(options["category"], options["id"]))
