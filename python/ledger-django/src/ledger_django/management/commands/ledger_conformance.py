"""Runs the store conformance suite on the database."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

from ledger_django.store import DjangoStore

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Runs the store conformance suite on the database. It writes streams in new test categories."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--yes", action="store_true", help="Write the test streams. Use a test database.")

    def handle(self, *args: Any, **options: Any) -> None:
        if not options["yes"]:
            raise CommandError("ledger: the suite writes streams in new test categories. Use a test database, and give --yes")
        command_tools = tools(self)
        store = command_tools.runtime.message_store
        factory = (lambda: DjangoStore(using=store.using)) if isinstance(store, DjangoStore) else None
        finish(command_tools.conformance(store_factory=factory))
