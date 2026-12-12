"""A message store in memory."""

from __future__ import annotations

import threading
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime

from .. import stream_name as streams
from ..errors import DuplicateMessageIdError, ExpectedVersionError
from ..message_data import MessageData, json_copy

Write = tuple[list[MessageData], str, int | None]


def check_expected_version(expected_version: int | None, current: int | None, stream_name: str) -> None:
    if expected_version is None:
        return
    expected = None if expected_version == -1 else expected_version
    if expected != current:
        raise ExpectedVersionError(f"The version of {stream_name} is {current}, not {expected_version}")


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
        they commit together, or none of them commits."""
        if getattr(self._local, "staged", None) is not None:
            yield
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
                if (
                    correlation is not None
                    and streams.category(message.metadata.get("correlationStreamName") or "") != correlation
                ):
                    continue
                if (
                    consumer_group_size is not None
                    and streams.group_member(message.stream_name or "", consumer_group_size) != consumer_group_member
                ):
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
            stream = self._streams.get(stream_name)
            return stream[-1].position if stream else None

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

    def _check_writes(self, writes: list[Write]) -> dict[str, int]:
        """Checks each write against the committed messages and the writes before it. Gives the
        last position of each stream."""
        versions: dict[str, int | None] = {}
        ids: set[str] = set()
        for messages, stream_name, expected_version in writes:
            if stream_name in versions:
                current = versions[stream_name]
            else:
                stream = self._streams.get(stream_name)
                current = stream[-1].position if stream else None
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
