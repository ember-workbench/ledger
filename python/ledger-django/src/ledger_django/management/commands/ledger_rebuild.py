"""Clears a view and applies each event again."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Clears a view and applies each event again: manage.py ledger_rebuild account_balances"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("name", help="The view_name of the view.")

    def handle(self, *args: Any, **options: Any) -> None:
        finish(tools(self).rebuild(options["name"]))
