"""Moves the consumers with a name back to the start."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Moves the consumers with a name back to the start. Stop the host first: manage.py ledger_rewind account_balances"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("name", help="The name of a view or a process.")

    def handle(self, *args: Any, **options: Any) -> None:
        finish(tools(self).rewind(options["name"]))
