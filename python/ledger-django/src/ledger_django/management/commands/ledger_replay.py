"""Prints the entity after each message of a stream as JSON lines."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandParser

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Prints the entity after each message of a stream as JSON lines: manage.py ledger_replay account-1"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("stream", help="The stream name of an entity.")

    def handle(self, *args: Any, **options: Any) -> None:
        finish(tools(self).replay(options["stream"]))
