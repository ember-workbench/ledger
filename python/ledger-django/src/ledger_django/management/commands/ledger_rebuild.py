"""Clears a view and applies each event again."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandParser

import ledger_django


class Command(BaseCommand):
    help = "Clears a view and applies each event again: manage.py ledger_rebuild account_balances"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("name", help="The view_name of the view.")

    def handle(self, *args: Any, **options: Any) -> None:
        count = ledger_django.runtime().rebuild_view(options["name"])
        self.stdout.write(f"ledger: {count} events applied to {options['name']}")
