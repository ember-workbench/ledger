"""A message store in memory."""

from __future__ import annotations

import threading
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime

from .. import stream_name as streams
from ..errors import DuplicateMessageIdError
from ..message_data import MessageData, json_copy
from ..message_store import check_expected_version

Write = tuple[list[MessageData], str, int | None]


def _copy(message: MessageData) -> MessageData:
    return MessageData(
        id=message.id,
        type=message.type,
        stream_name=message.stream_name,
        position=message.position,
        global_position=message.global_position,
        data=json_copy(message.data),
        metadata=json_copy(message.metadata),
        time=message.time,
    )


def _has_correlation(message: MessageData, correlation: str | None) -> bool:
    return correlation is None or streams.category(message.metadata.get("correlationStreamName") or "") == correlation


def _is_for(message: MessageData, member: int | None, size: int | None) -> bool:
    """True when the message is for the member of the consumer group, or when there is no group."""
    return size is None or streams.group_member(message.stream_name or "", size) == member


class MemoryStore:
    """A message store in memory. For tests and demos. It keeps the stored form through JSON, as
    a database does."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._local = threading.local()
        self.clear()

    def capabilities(self) -> list[str]:
        return ["transaction", "consumer_groups"]

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """The writes in the block are not visible to other threads until the block ends. Then
        they commit together, or none of them commits. A block in a block is a savepoint: when it
        fails, only its writes are dropped."""
        staged = getattr(self._local, "staged", None)
        if staged is not None:
            count = len(staged)
            try:
                yield
            except BaseException:
                del staged[count:]
                raise
            return
        self._local.staged = []
        try:
            yield
            self._commit(self._local.staged)
        finally:
            self._local.staged = None

    def write(self, messages: Sequence[MessageData], stream_name: str, expected_version: int | None = None) -> int:
        write: Write = (list(messages), stream_name, expected_version)
        staged = getattr(self._local, "staged", None)
        if staged is not None:
            with self._lock:
                position = self._check_writes([*staged, write])[stream_name]
            staged.append(write)
            return position
        return self._commit([write])[stream_name]

    def read_stream(self, stream_name: str, position: int = 0, batch_size: int = 1000) -> list[MessageData]:
        with self._lock:
            selected = [message for message in self._streams.get(stream_name, []) if (message.position or 0) >= position]
            return [_copy(message) for message in selected[:batch_size]]

    # skillsaw-exempt CQ-PARAM: The MessageStore protocol sets these parameters
    def read_category(
        self,
        category: str,
        position: int = 1,
        batch_size: int = 1000,
        correlation: str | None = None,
        consumer_group_member: int | None = None,
        consumer_group_size: int | None = None,
    ) -> list[MessageData]:
        with self._lock:
            selected = []
            for message in self._all:
                if (message.global_position or 0) < position or message.category != category:
                    continue
                if not _has_correlation(message, correlation) or not _is_for(message, consumer_group_member, consumer_group_size):
                    continue
                selected.append(message)
                if len(selected) >= batch_size:
                    break
            return [_copy(message) for message in selected]

    def last_message(self, stream_name: str) -> MessageData | None:
        with self._lock:
            stream = self._streams.get(stream_name)
            return _copy(stream[-1]) if stream else None

    def stream_version(self, stream_name: str) -> int | None:
        with self._lock:
            return self._version(stream_name)

    def message_by_id(self, id: str) -> MessageData | None:
        with self._lock:
            message = self._by_id.get(id)
            return _copy(message) if message else None

    def read_by_causation(self, id: str) -> list[MessageData]:
        with self._lock:
            return [_copy(message) for message in self._all if message.causation_id == id]

    def clear(self) -> None:
        """Removes each message. For tests."""
        with self._lock:
            self._streams: dict[str, list[MessageData]] = {}
            self._all: list[MessageData] = []
            self._by_id: dict[str, MessageData] = {}
            self._global_position = 0

    def _version(self, stream_name: str) -> int | None:
        stream = self._streams.get(stream_name)
        return stream[-1].position if stream else None

    def _check_writes(self, writes: list[Write]) -> dict[str, int]:
        """Checks each write against the committed messages and the writes before it. Gives the
        last position of each stream."""
        versions: dict[str, int | None] = {}
        ids: set[str] = set()
        for messages, stream_name, expected_version in writes:
            current = versions[stream_name] if stream_name in versions else self._version(stream_name)
            check_expected_version(expected_version, current, stream_name)
            for message in messages:
                if message.id in ids or message.id in self._by_id:
                    raise DuplicateMessageIdError(f"The message ID {message.id} is already in the message store")
                ids.add(message.id)
            versions[stream_name] = (-1 if current is None else current) + len(messages)
        return versions  # type: ignore[return-value]

    def _commit(self, writes: list[Write]) -> dict[str, int]:
        with self._lock:
            versions = self._check_writes(writes)
            time = datetime.now(UTC)
            for messages, stream_name, _expected in writes:
                stream = self._streams.setdefault(stream_name, [])
                for message in messages:
                    self._global_position += 1
                    stored = MessageData(
                        id=message.id,
                        type=message.type,
                        stream_name=stream_name,
                        position=len(stream),
                        global_position=self._global_position,
                        data=json_copy(message.data),
                        metadata=json_copy(message.metadata),
                        time=time,
                    )
                    stream.append(stored)
                    self._all.append(stored)
                    self._by_id[stored.id] = stored
            return versions
