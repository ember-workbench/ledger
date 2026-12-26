"""The command line of ledger-fastapi::

ledger-fastapi consume myapp.ledger:ledger            # the consumers and the clocks
ledger-fastapi streams myapp.ledger:ledger account    # the streams of a category
ledger-fastapi read myapp.ledger:ledger account-1     # the messages of a stream, as JSON lines
ledger-fastapi replay myapp.ledger:ledger account-1   # the entity after each message
ledger-fastapi rebuild myapp.ledger:ledger balances   # clears a view and applies each event again
ledger-fastapi rewind myapp.ledger:ledger balances    # moves a consumer back to the start
ledger-fastapi snapshots-drop myapp.ledger:ledger account [id]
ledger-fastapi contract myapp.ledger:ledger --output ledger-contract.json
ledger-fastapi conformance myapp.ledger:ledger --yes  # the store suite, on a test database
"""

from __future__ import annotations

import argparse
import importlib
import os
import signal
import sys
from collections.abc import Sequence

from ledger_core import Host
from ledger_core.tools import Tools

from . import Ledger, __version__


def load(target: str) -> Ledger:
    """Finds the Ledger object at `module:attribute`, also in a module of the current folder: a
    console script does not have the current folder on its import path."""
    module_name, _, attribute = target.partition(":")
    if not attribute:
        raise SystemExit(f"Give the Ledger object as module:attribute, not {target}")
    folder = os.getcwd()
    if folder not in sys.path:
        sys.path.append(folder)
    value = getattr(importlib.import_module(module_name), attribute)
    if not isinstance(value, Ledger):
        raise SystemExit(f"{target} is not a Ledger object")
    return value


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ledger-fastapi")
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name: str, help_text: str) -> argparse.ArgumentParser:
        sub = commands.add_parser(name, help=help_text)
        sub.add_argument("ledger", help="The Ledger object, as module:attribute.")
        return sub

    consume = command("consume", "Run the consumers (commands, async views, processes) and the clocks.")
    consume.add_argument("--name", default="host", help="The name of the consumer positions.")
    consume.add_argument("--group-member", type=int, help="The member of a consumer group, from 0.")
    consume.add_argument("--group-size", type=int, help="The size of a consumer group.")
    consume.add_argument("--interval", type=float, default=0.1, help="The wait after a read with no messages.")
    consume.add_argument("--once", action="store_true", help="Read each consumer one time, run the clocks, then stop.")

    command("streams", "List the streams of a category.").add_argument("category", help="For example account.")

    read = command("read", "Print the messages of a stream, or of a category, as JSON lines.")
    read.add_argument("name", help="A stream name, or a category (a name with no '-').")
    read.add_argument("--position", type=int, help="The first position (a global position for a category).")
    read.add_argument("--limit", type=int, default=100, help="The most messages to print.")

    command("replay", "Print the entity after each message of a stream as JSON lines.").add_argument(
        "stream", help="The stream name of an entity."
    )
    command("rebuild", "Clear a view and apply each event again.").add_argument("view", help="The view_name of the view.")
    rewind = command("rewind", "Move the consumers with a name back to the start. Stop the hosts first.")
    rewind.add_argument("name", help="The name of a view or a process, or host for the commands.")
    rewind.add_argument("--group-member", type=int, help="Move only this member of a consumer group, from 0.")
    rewind.add_argument("--group-size", type=int, help="The size of that group. With no group, each member moves.")

    drop = command("snapshots-drop", "Make the store ignore the snapshots of a category, or of one entity.")
    drop.add_argument("category", help="The category of the entities.")
    drop.add_argument("id", nargs="?", help="The ID of one entity.")

    command("contract", "Write ledger-contract.json.").add_argument(
        "--output", default="ledger-contract.json", help="The file to write."
    )
    command("conformance", "Run the store conformance suite on the database.").add_argument(
        "--yes", action="store_true", help="Write the test streams. Use a test database."
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    options = _parser().parse_args(argv)
    ledger = load(options.ledger)
    if options.command == "consume":
        return _consume(ledger, options)
    if options.command == "conformance":
        return _conformance(ledger, options)
    if options.command in ("streams", "read", "replay"):
        return _print(ledger, options)
    return _change(ledger, options)


def _print(ledger: Ledger, options: argparse.Namespace) -> int:
    """The commands that only read."""
    tools = Tools(ledger.runtime)
    if options.command == "streams":
        return tools.streams(options.category)
    if options.command == "read":
        return tools.read(options.name, position=options.position, limit=options.limit)
    return tools.replay(options.stream)


def _host(ledger: Ledger, options: argparse.Namespace, name: str = "host") -> Host:
    """The host with `--group-member` and `--group-size`: one member of a group, or no group."""
    if (options.group_member is None) != (options.group_size is None):
        raise SystemExit("Give --group-member and --group-size together")
    return ledger.host(name=name, group_member=options.group_member, group_size=options.group_size)


def _change(ledger: Ledger, options: argparse.Namespace) -> int:
    """The commands that write to the message store, to a view or to a file."""
    tools = Tools(ledger.runtime)
    if options.command == "rebuild":
        return tools.rebuild(options.view)
    if options.command == "rewind":
        return tools.rewind(options.name, _host(ledger, options))
    if options.command == "snapshots-drop":
        return tools.drop_snapshots(options.category, options.id)
    return tools.contract(options.output, f"ledger-fastapi {__version__}")


def _conformance(ledger: Ledger, options: argparse.Namespace) -> int:
    if not options.yes:
        print("ledger: the suite writes streams in new test categories. Use a test database, and give --yes")
        return 1
    return Tools(ledger.runtime).conformance()


def _consume(ledger: Ledger, options: argparse.Namespace) -> int:
    host = _host(ledger, options, options.name)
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
