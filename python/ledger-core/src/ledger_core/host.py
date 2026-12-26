"""The host: the consumers and the clocks of a runtime."""

from __future__ import annotations

import threading
from collections import Counter
from collections.abc import Callable
from datetime import datetime
from functools import partial

from .consumer import Consumer
from .errors import ConfigurationError
from .message_data import MessageData
from .process import Process
from .runtime import Runtime
from .view import View

Handle = Callable[[MessageData], str]


class Host:
    """Runs the consumers and the clocks of a runtime:

    - a consumer on the command streams of each handler category, named `name`. In async
      mode it handles the commands. In direct mode it finishes the commands that a request did
      not finish.
    - a consumer for each async view and each category that it reads, named after the view.
    - a consumer for each process and each category that it reads, named after the process.
    - each clock, one time in each of its intervals::

        host = Host(runtime)
        host.run_once()            # one read of each consumer, then the clocks
        host.run(interval=0.1)     # until host.stop()

    `around` wraps each run: a framework closes its stale database connections there."""

    def __init__(
        self,
        runtime: Runtime,
        name: str = "host",
        group_member: int | None = None,
        group_size: int | None = None,
        around: Callable[[Callable[[], Counter[str]]], Counter[str]] | None = None,
    ) -> None:
        self.runtime = runtime
        self.around = around
        self._group = (group_member, group_size)
        self._last_slots: dict[type, datetime] = {}
        self._stopped = threading.Event()
        self.consumers: list[tuple[Consumer, Handle]] = []

        for category in dict.fromkeys(handler.category_name() for handler in runtime.handlers):
            self._add(f"{category}:command", name, runtime.consume_command)
        for view_class in runtime.views:
            self._add_view(view_class)
        for process_class in runtime.processes:
            self._add_process(process_class)

    def _add_view(self, view_class: type[View]) -> None:
        if view_class.is_inline():
            return
        for category in view_class.reads:
            self._add(category, view_class.name(), partial(self.runtime.apply_view, view_class))

    def _add_process(self, process_class: type[Process]) -> None:
        for source in process_class.reads:
            handle = partial(self.runtime.run_process, process_class)
            self._add(source.category, process_class.name(), handle, correlation=source.correlation)

    def _add(self, category: str, name: str, handle: Handle, correlation: str | None = None) -> None:
        member, size = self._group
        consumer = Consumer(
            self.runtime.message_store, category, name=name, group_member=member, group_size=size, correlation=correlation
        )
        self.consumers.append((consumer, handle))

    def consume(self) -> Counter[str]:
        """Reads each consumer one time. Gives the counts of the outcomes."""
        counts: Counter[str] = Counter()
        for consumer, handle in self.consumers:
            counts.update(consumer.run_once(handle))
        return counts

    def tick(self, now: datetime | None = None) -> int:
        """Runs each clock that has a new interval at the time `now`. Gives the count of the
        commands sent."""
        now = now or self.runtime.clock()
        sent = 0
        for clock_class in self.runtime.clocks:
            slot = clock_class.slot(now)
            if self._last_slots.get(clock_class) == slot:
                continue
            self._last_slots[clock_class] = slot
            sent += self.runtime.tick(clock_class, now)["sent"]
        return sent

    def run_once(self) -> Counter[str]:
        """Reads each consumer one time, then runs the clocks. Gives the counts of the
        outcomes."""
        counts = self.consume()
        sent = self.tick()
        if sent:
            counts["sent"] += sent
        return counts

    def run(self, interval: float = 0.1) -> None:
        """Runs until `stop`. Waits `interval` seconds after a run that gave no messages."""
        while not self._stopped.is_set():
            counts = self.around(self.run_once) if self.around else self.run_once()
            if sum(counts.values()) == 0:
                self._stopped.wait(interval)

    def stop(self) -> None:
        self._stopped.set()

    def rewind(self, name: str) -> None:
        """Moves each consumer with the name back to the start of its category. The next run
        gives it each message again. A host with no group moves each member of a group. A member
        moves only itself."""
        selected = [consumer for consumer, _handle in self.consumers if consumer.name == name]
        if not selected:
            raise ConfigurationError(f"No consumer is named {name}")
        for consumer in selected:
            consumer.seek(0)
