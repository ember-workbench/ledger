"""Runs the consumers (commands, async views, processes) and the clocks until the process stops."""

from __future__ import annotations

import signal
from collections import Counter
from collections.abc import Callable
from typing import Any

from django.core.management.base import BaseCommand, CommandParser
from django.db import close_old_connections

from ledger_django.conf import ledger_settings

from ._tools import group_host


def _fresh_connections(read: Callable[[], Counter[str]]) -> Counter[str]:
    close_old_connections()
    try:
        return read()
    finally:
        close_old_connections()


class Command(BaseCommand):
    help = "Runs the consumers (commands, async views, processes) and the clocks until the process stops."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--name", default="host", help="The name of the consumer positions.")
        parser.add_argument("--group-member", type=int, help="The member of a consumer group, from 0.")
        parser.add_argument("--group-size", type=int, help="The size of a consumer group.")
        parser.add_argument("--once", action="store_true", help="Read each consumer one time, run the clocks, then stop.")

    def handle(self, *args: Any, **options: Any) -> None:
        host = group_host(options, name=options["name"], around=_fresh_connections)
        if options["once"]:
            counts = _fresh_connections(host.run_once)
            self.stdout.write(", ".join(f"{key}: {value}" for key, value in sorted(counts.items())) or "No messages")
            return
        for number in (signal.SIGINT, signal.SIGTERM):
            signal.signal(number, lambda *_: host.stop())
        host.run(interval=ledger_settings().poll_interval)
