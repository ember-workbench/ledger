"""Consumers read a category in order."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable

from . import stream_name as streams
from .message_data import MessageData
from .message_store import MessageStore

POSITION_TYPE = "ledger.position"


class Consumer:
    """Reads one category in global position order, from its last position, and gives each
    message to a function. It keeps its position in the stream `<category>:position-<name>`
    (`account:command+position-<name>` for a category with types)::

        consumer = Consumer(store, "account:command", name="host")
        consumer.run_once(runtime.consume_command)

    When the function gives "unfinished", the consumer stops before that message, so the next
    run gives it again. `correlation` reads only the messages with a `correlationStreamName` of
    that category."""

    def __init__(
        self,
        message_store: MessageStore,
        category: str,
        name: str = "default",
        batch_size: int = 100,
        position_interval: int = 100,
        group_member: int | None = None,
        group_size: int | None = None,
        correlation: str | None = None,
    ) -> None:
        self.message_store = message_store
        self.category = category
        self.name = name
        self.batch_size = batch_size
        self.position_interval = position_interval
        self.group_member = group_member
        self.group_size = group_size
        self.correlation = correlation

    @property
    def position_stream(self) -> str:
        return streams.build(self.category, self.name, type="position")

    def position(self) -> int:
        """The global position of the next message to read."""
        last = self.message_store.last_message(self.position_stream)
        return int(last.data["position"]) + 1 if last else 1

    def run_once(self, handle: Callable[[MessageData], str]) -> Counter[str]:
        """Reads until there are no new messages. Gives a count for each outcome."""
        counts: Counter[str] = Counter()
        next_position = self.position()
        since_write = 0
        while True:
            batch = self.message_store.read_category(
                self.category,
                position=next_position,
                batch_size=self.batch_size,
                correlation=self.correlation,
                consumer_group_member=self.group_member,
                consumer_group_size=self.group_size,
            )
            for message in batch:
                outcome = handle(message)
                counts[outcome] += 1
                if outcome == "unfinished":
                    if since_write > 0:
                        self._write_position(next_position - 1)
                    return counts
                next_position = (message.global_position or 0) + 1
                since_write += 1
                if since_write >= self.position_interval:
                    self._write_position(message.global_position or 0)
                    since_write = 0
            if len(batch) < self.batch_size:
                break
        if since_write > 0:
            self._write_position(next_position - 1)
        return counts

    def seek(self, global_position: int) -> None:
        """Moves the consumer to a position: the next read starts after `global_position`. Zero
        reads the category again from the start."""
        self._write_position(global_position)

    def _write_position(self, global_position: int) -> None:
        self.message_store.write([MessageData(type=POSITION_TYPE, data={"position": global_position})], self.position_stream)
