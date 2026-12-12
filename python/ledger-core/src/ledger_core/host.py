"""The host: the consumers of the command streams."""

from __future__ import annotations

import threading
from collections import Counter
from collections.abc import Callable

from .consumer import Consumer
from .runtime import Runtime


class Host:
    """Runs a consumer on the command streams of each handler category. In async mode, it
    handles the commands. In direct mode, it finishes the commands that a request did not
    finish::

        host = Host(runtime)
        host.run_once()            # one read of each category
        host.run(interval=0.1)     # until host.stop()

    `around` wraps each read: a framework closes its stale database connections there."""

    def __init__(
        self,
        runtime: Runtime,
        name: str = "host",
        group_member: int | None = None,
        group_size: int | None = None,
        around: Callable[[Callable[[], Counter[str]]], Counter[str]] | None = None,
    ) -> None:
        self.runtime = runtime
        categories = dict.fromkeys(handler.category_name() for handler in runtime.handlers)
        self.consumers = [
            Consumer(
                runtime.message_store,
                f"{category}:command",
                name=name,
                group_member=group_member,
                group_size=group_size,
            )
            for category in categories
        ]
        self.around = around
        self._stopped = threading.Event()

    def run_once(self) -> Counter[str]:
        """Reads each category one time. Gives the counts of the outcomes."""
        counts: Counter[str] = Counter()
        for consumer in self.consumers:
            counts.update(consumer.run_once(self.runtime.consume_command))
        return counts

    def run(self, interval: float = 0.1) -> None:
        """Reads until `stop`. Waits `interval` seconds after a read that gave no messages."""
        while not self._stopped.is_set():
            counts = self.around(self.run_once) if self.around else self.run_once()
            if sum(counts.values()) == 0:
                self._stopped.wait(interval)

    def stop(self) -> None:
        self._stopped.set()
