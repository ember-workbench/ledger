"""Writes ledger-contract.json, for the ledger-ember-types generator."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandParser

import ledger_django

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Writes ledger-contract.json, for the ledger-ember-types generator."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--output", default="ledger-contract.json", help="The file to write.")

    def handle(self, *args: Any, **options: Any) -> None:
        finish(tools(self).contract(options["output"], f"ledger-django {ledger_django.__version__}"))
