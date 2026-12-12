"""The command line of ledger-fastapi::

ledger-fastapi consume myapp.ledger:ledger            # the consumers and the clocks
ledger-fastapi rebuild myapp.ledger:ledger balances   # clears a view and applies each event again
ledger-fastapi contract myapp.ledger:ledger --output ledger-contract.json
"""

from __future__ import annotations

import argparse
import importlib
import json
import signal
import sys
from collections.abc import Sequence
from pathlib import Path

from . import Ledger


def load(target: str) -> Ledger:
    """Finds the Ledger object at `module:attribute`."""
    module_name, _, attribute = target.partition(":")
    if not attribute:
        raise SystemExit(f"Give the Ledger object as module:attribute, not {target}")
    value = getattr(importlib.import_module(module_name), attribute)
    if not isinstance(value, Ledger):
        raise SystemExit(f"{target} is not a Ledger object")
    return value


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="ledger-fastapi")
    commands = parser.add_subparsers(dest="command", required=True)

    consume = commands.add_parser("consume", help="Run the consumers (commands, async views, processes) and the clocks.")
    consume.add_argument("ledger", help="The Ledger object, as module:attribute.")
    consume.add_argument("--name", default="host", help="The name of the consumer positions.")
    consume.add_argument("--group-member", type=int, help="The member of a consumer group, from 0.")
    consume.add_argument("--group-size", type=int, help="The size of a consumer group.")
    consume.add_argument("--interval", type=float, default=0.1, help="The wait after a read with no messages.")
    consume.add_argument("--once", action="store_true", help="Read each consumer one time, run the clocks, then stop.")

    rebuild = commands.add_parser("rebuild", help="Clear a view and apply each event again.")
    rebuild.add_argument("ledger", help="The Ledger object, as module:attribute.")
    rebuild.add_argument("view", help="The view_name of the view.")

    write = commands.add_parser("contract", help="Write ledger-contract.json.")
    write.add_argument("ledger", help="The Ledger object, as module:attribute.")
    write.add_argument("--output", default="ledger-contract.json", help="The file to write.")

    options = parser.parse_args(argv)
    ledger = load(options.ledger)
    if options.command == "contract":
        path = Path(options.output)
        path.write_text(json.dumps(ledger.contract(), indent=2) + "\n", "utf-8")
        print(f"Wrote {path}")
        return 0
    if options.command == "rebuild":
        count = ledger.rebuild_view(options.view)
        print(f"ledger: {count} events applied to {options.view}")
        return 0

    host = ledger.host(name=options.name, group_member=options.group_member, group_size=options.group_size)
    if options.once:
        counts = host.run_once()
        print(", ".join(f"{key}: {value}" for key, value in sorted(counts.items())) or "No messages")
        return 0
    for number in (signal.SIGINT, signal.SIGTERM):
        signal.signal(number, lambda *_: host.stop())
    host.run(interval=options.interval)
    return 0


if __name__ == "__main__":
    sys.exit(main())
