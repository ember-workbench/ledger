"""Writes ledger-contract.json, for the ledger-ember-types generator."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from django.core.management.base import BaseCommand, CommandParser

import ledger_django
from ledger_core import contract_json


class Command(BaseCommand):
    help = "Writes ledger-contract.json, for the ledger-ember-types generator."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--output", default="ledger-contract.json", help="The file to write.")

    def handle(self, *args: Any, **options: Any) -> None:
        path = Path(options["output"])
        server = f"ledger-django {ledger_django.__version__}"
        path.write_text(contract_json(ledger_django.runtime(), server) + "\n", "utf-8")
        self.stdout.write(f"Wrote {path}")
