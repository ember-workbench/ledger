"""The position of a consumer in the message store."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

from . import stream_name as streams
from .errors import ConfigurationError, ExpectedVersionError
from .message_data import MessageData
from .message_store import MessageStore

POSITION_TYPE = "ledger.position"

log = logging.getLogger("ledger")

_LOST = (
    " If a group of Ledger 0.1 wrote that position, its members can have lost messages before it: "
    'see "Upgrade a group of Ledger 0.1" in docs/views-and-processes.md'
)


@dataclass(frozen=True)
class GroupStart:
    """The start of a group: its members read after `position`. `version` is its place in the
    shared stream."""

    position: int
    version: int


def _position_of(message: MessageData) -> int:
    return int(message.data["position"])


def _group_size_of(message: MessageData) -> int | None:
    """The size of the group that a position in the shared stream starts. None: a consumer with no
    group wrote it."""
    size = message.data.get("groupSize")
    return None if size is None else int(size)


def _checked_size(member: int | None, size: int | None) -> int:
    """The size of a group, or 1 for a consumer with no group. A member that the group does not have
    reads no message, or leaves the messages of a member with no consumer. Nothing else shows it, so
    it is an error."""
    count = 1 if size is None else size
    if not isinstance(count, int) or count < 1:
        raise ConfigurationError(f"The size of a group is a whole number of 1 or more, not {size}")
    is_member = count == 1 if member is None else isinstance(member, int) and member in range(count)
    if is_member:
        return count
    if member is None or size is None:
        raise ConfigurationError("Give the member and the size of the group together")
    raise ConfigurationError(f"A group of {size} has no member {member}: the members are from 0 to {count - 1}")


class ConsumerPosition:
    """The position of a consumer. "The positions of a consumer" in conformance/README.md has the
    rules, which are the same in each language:

    - A consumer with no group keeps its position in the shared stream,
      `<category>:position-<name>`.
    - A member of a group keeps its position in its own stream,
      `<shared stream>+<member>of<size>`. The shared stream then has the start of the group: a
      position with a `groupSize`.
    - When the group changes, the new consumers start at the lowest position of the old ones, so no
      message is lost. A consumer can get a message again."""

    def __init__(self, store: MessageStore, category: str, name: str, member: int | None, size: int | None) -> None:
        self._store = store
        self._category = category
        self._name = name
        self._size = _checked_size(member, size)
        self._shared = streams.position_stream(category, name)
        self._start: GroupStart | None = None
        # The stream that has the position of this consumer.
        self.stream = streams.position_stream(category, name, member=member or 0, size=self._size)

    def read(self) -> int:
        """The global position of the last message that the consumer handled, or zero."""
        while True:
            shared = self._store.last_message(self._shared)
            position = self._read_member(shared) if self._size > 1 else self._read_alone(shared)
            if position is not None:
                return position

    def write(self, position: int) -> None:
        start = {} if self._start is None else {"groupStart": self._start.version}
        self._append(self.stream, {"position": position, **start})

    def move(self, position: int) -> None:
        """Moves a member of a group. With no group, moves each consumer with the name, in a group
        of each size."""
        if self._size == 1:
            self._append(self._shared, {"position": position, "groupSize": 1})
            return
        self.read()
        self.write(position)

    def _read_alone(self, shared: MessageData | None) -> int:
        if shared is None:
            return 0
        if (_group_size_of(shared) or 1) == 1:
            return _position_of(shared)
        position = self._lowest(shared)
        self.write(position)
        return position

    def _read_member(self, shared: MessageData | None) -> int | None:
        """Gives None when another member wrote to the shared stream first: read it again."""
        start = self._start_to_follow(shared) or self._start_group(shared)
        if start is None:
            return None
        self._start = start
        own = self._store.last_message(self.stream)
        if own is not None and own.data.get("groupStart") == start.version:
            return _position_of(own)
        self.write(start.position)
        return start.position

    def _start_to_follow(self, shared: MessageData | None) -> GroupStart | None:
        """The start that this member follows, or None when it must start the group. A member that
        runs does not follow a consumer with no group, a group of another size or a host of Ledger
        0.1: they run at the same time only during a deploy."""
        if shared is None:
            return None
        size = _group_size_of(shared)
        if size == self._size:
            return GroupStart(_position_of(shared), shared.position or 0)
        return None if size == 1 else self._start

    def _start_group(self, shared: MessageData | None) -> GroupStart | None:
        """Writes the start of the group. Gives None when another member wrote to the shared stream
        first."""
        position = self._lowest(shared) if shared else 0
        expected = -1 if shared is None else shared.position
        try:
            version = self._append(self._shared, {"position": position, "groupSize": self._size}, expected)
        except ExpectedVersionError:
            return None
        # One line for each start: the members can get messages again after it.
        lost = _LOST if shared and _group_size_of(shared) is None else ""
        log.warning("the group of %s starts after position %s of %s.%s", self._size, position, self._shared, lost)
        return GroupStart(position, version)

    def _lowest(self, shared: MessageData) -> int:
        """The lowest position of the consumers that used the shared stream before: each of them
        handled its messages up to it."""
        size = _group_size_of(shared)
        positions = [_position_of(shared)] if size is None else []
        for member in range(size or self._size):
            stream = streams.position_stream(self._category, self._name, member=member, size=size or self._size)
            last = self._store.last_message(stream)
            if last is None or (size is not None and last.data.get("groupStart") != shared.position):
                last = shared  # This member has no position since the start of its group.
            positions.append(_position_of(last))
        return min(positions)

    def _append(self, stream: str, data: dict[str, Any], expected_version: int | None = None) -> int:
        return self._store.write([MessageData(type=POSITION_TYPE, data=data)], stream, expected_version)
