"""Consumers read a category in order."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterator

from .consumer_position import POSITION_TYPE as POSITION_TYPE
from .consumer_position import ConsumerPosition
from .message_data import MessageData
from .message_store import MessageStore


class Consumer:
    """Reads one category in global position order, from its last position, and gives each
    message to a function. It keeps its position in the stream `<category>:position-<name>`
    (`account:command+position-<name>` for a category with types). A member of a group keeps it in
    its own stream, `<category>:position-<name>+<member>of<size>`::

        consumer = Consumer(store, "account:command", name="host")
        consumer.run_once(runtime.consume_command)

    When the function gives "unfinished", the consumer stops before that message, so the next
    run gives it again. `correlation` reads only the messages with a `correlationStreamName` of
    that category."""

    # skillsaw-exempt CQ-PARAM: The public options of a consumer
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
        self._position = ConsumerPosition(message_store, category, name, group_member, group_size)

    @property
    def position_stream(self) -> str:
        return self._position.stream

    def position(self) -> int:
        """The global position of the next message to read. On its first read, a member of a group
        writes where it starts."""
        return self._position.read() + 1

    def run_once(self, handle: Callable[[MessageData], str]) -> Counter[str]:
        """Reads until there are no new messages. Gives a count for each outcome."""
        counts: Counter[str] = Counter()
        next_position = self.position()
        since_write = 0
        for message in self._messages(next_position):
            outcome = handle(message)
            counts[outcome] += 1
            if outcome == "unfinished":
                break
            next_position = (message.global_position or 0) + 1
            since_write += 1
            if since_write >= self.position_interval:
                self._write_position(message.global_position or 0)
                since_write = 0
        if since_write > 0:
            self._write_position(next_position - 1)
        return counts

    def _messages(self, position: int) -> Iterator[MessageData]:
        """The messages of the category from a position. It reads the next batch after the last
        message of a batch is handled."""
        while True:
            batch = self.message_store.read_category(
                self.category,
                position=position,
                batch_size=self.batch_size,
                correlation=self.correlation,
                consumer_group_member=self.group_member,
                consumer_group_size=self.group_size,
            )
            yield from batch
            if len(batch) < self.batch_size:
                return
            position = (batch[-1].global_position or 0) + 1

    def seek(self, global_position: int) -> None:
        """Moves the consumer to a position: the next read starts after `global_position`. Zero
        reads the category again from the start. A consumer with no group also moves each member of
        a group with its name. A member moves only itself."""
        self._position.move(global_position)

    def _write_position(self, global_position: int) -> None:
        self._position.write(global_position)
