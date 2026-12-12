"""The Tools of ledger-core, for the Django commands."""

from __future__ import annotations

from django.core.management.base import BaseCommand, CommandError

import ledger_django
from ledger_core.tools import Tools


def tools(command: BaseCommand) -> Tools:
    return Tools(ledger_django.runtime(), out=command.stdout)  # type: ignore[arg-type]


def finish(status: int) -> None:
    if status != 0:
        raise CommandError("ledger: a step failed")
