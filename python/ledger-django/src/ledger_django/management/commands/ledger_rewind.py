"""Moves the consumers with a name back to the start."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser

import ledger_django
from ledger_core import Host

from ._tools import finish, tools


class Command(BaseCommand):
    help = "Moves the consumers with a name back to the start. Stop the hosts first: manage.py ledger_rewind account_balances"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("name", help="The name of a view or a process, or host for the commands.")
        parser.add_argument("--group-member", type=int, help="Move only this member of a consumer group, from 0.")
        parser.add_argument("--group-size", type=int, help="The size of that group. With no group, each member moves.")

    def handle(self, *args: Any, **options: Any) -> None:
        member, size = options["group_member"], options["group_size"]
        if (member is None) != (size is None):
            raise CommandError("Give --group-member and --group-size together")
        finish(tools(self).rewind(options["name"], Host(ledger_django.runtime(), group_member=member, group_size=size)))
