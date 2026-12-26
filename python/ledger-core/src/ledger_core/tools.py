"""The commands of the CLI, for a runtime. The Django commands and the ledger-fastapi command line
use them. Each method writes to ``out`` and gives the exit status: 0, or 1 when a step failed."""

from __future__ import annotations

import json
import sys
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, Any, TextIO

from .contract import contract_json
from .host import Host
from .inspector import Inspector
from .message_store import MessageStore

if TYPE_CHECKING:
    from .runtime import Runtime


def _plural(count: int, one: str, many: str) -> str:
    return f"{count} {one if count == 1 else many}"


class Tools:
    """``Tools(runtime).streams("account")`` prints the streams of a category."""

    def __init__(self, runtime: Runtime, out: TextIO | None = None) -> None:
        self.runtime = runtime
        self.out = out or sys.stdout
        self.inspector = Inspector(runtime)

    def _print(self, text: str) -> None:
        self.out.write(text + "\n")

    def streams(self, category: str) -> int:
        """A table of the streams of a category: name, version, the type and time of the last message."""
        rows = [[row["streamName"], row["version"], row["type"], row["time"] or ""] for row in self.inspector.streams(category)]
        self._table(["stream", "version", "last type", "last time"], rows)
        return 0

    def read(self, name: str, position: int | None = None, limit: int = 100) -> int:
        """The messages of a stream, or of a category, as one JSON object on each line."""
        for message in self.inspector.read(name, position=position, limit=limit):
            self._print(json.dumps(message, separators=(",", ":")))
        return 0

    def replay(self, stream_name: str) -> int:
        """The entity after each message of a stream, as one JSON object on each line."""
        for row in self.inspector.replay(stream_name):
            self._print(json.dumps(row, separators=(",", ":")))
        return 0

    def drop_snapshots(self, category: str, entity_id: str | None = None) -> int:
        count = self.inspector.drop_snapshots(category, entity_id)
        self._print(f"ledger: dropped the snapshots of {_plural(count, 'entity', 'entities')}")
        return 0

    def rebuild(self, view_name: str) -> int:
        count = self.runtime.rebuild_view(view_name)
        self._print(f"ledger: {_plural(count, 'event', 'events')} applied to {view_name}")
        return 0

    def rewind(self, name: str, host: Host | None = None) -> int:
        """Moves the consumers with the name back to the start: each member of a group, or one
        member when the host is that member. Stop the hosts first: a host that runs keeps its
        position in memory, and writes it again."""
        host = host or Host(self.runtime)
        host.rewind(name)
        consumer = host.consumers[0][0]
        only = f" (only member {consumer.group_member or 0} of {consumer.group_size})" if (consumer.group_size or 1) > 1 else ""
        self._print(f"ledger: the consumers named {name} start again from the first message{only}")
        return 0

    def contract(self, path: str | Path, server: str) -> int:
        Path(path).write_text(contract_json(self.runtime, server) + "\n", "utf-8")
        self._print(f"ledger: wrote {path}")
        return 0

    def conformance(self, store_factory: Callable[[], MessageStore] | None = None) -> int:
        """Runs the store conformance suite on the message store of the runtime. The suite writes
        streams in new categories (test<hex>), so use a test database."""
        from .conformance import StoreRunner

        runner = StoreRunner(self.runtime.message_store, store_factory=store_factory)
        counts: Counter[str] = Counter()
        for case in runner.cases():
            counts[self._conformance_case(runner, case)] += 1
        self._print(f"ledger: {counts['passed']} passed, {counts['failed']} failed, {counts['skipped']} skipped")
        return 0 if counts["failed"] == 0 else 1

    def _conformance_case(self, runner: Any, case: dict[str, Any]) -> str:
        if not runner.supported(case):
            self._print(f"skip {case['name']} (the store does not have {', '.join(case.get('capabilities') or [])})")
            return "skipped"
        try:
            runner.run(case)
        except Exception as error:  # noqa: BLE001 - each failure is a line of the report
            self._print(f"FAIL {case['name']}: {error}")
            return "failed"
        self._print(f"ok   {case['name']}")
        return "passed"

    def _table(self, headers: list[str], rows: list[list[str]]) -> None:
        widths = [max(len(str(row[index])) for row in [headers, *rows]) for index in range(len(headers))]
        for row in [headers, *rows]:
            self._print("  ".join(str(cell).ljust(widths[index]) for index, cell in enumerate(row)).rstrip())
