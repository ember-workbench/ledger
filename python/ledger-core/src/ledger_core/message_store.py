"""The interface of a message store (conformance/README.md)."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import AbstractContextManager
from typing import Protocol

from .errors import ExpectedVersionError
from .message_data import MessageData


class MessageStore(Protocol):
    """A message store. The store suite of conformance/ checks an adapter.

    An adapter can also have `capabilities()` (a list of names, for example `transaction` and
    `consumer_groups`), `transaction()` (a context manager: the writes in it commit together)
    and `clear()` (removes each message, for tests)."""

    def write(self, messages: Sequence[MessageData], stream_name: str, expected_version: int | None = None) -> int:
        """Writes the messages at the end of the stream. Gives the position of the last one.
        `expected_version` -1 means that the stream must have no messages."""
        ...

    def read_stream(self, stream_name: str, position: int = 0, batch_size: int = 1000) -> list[MessageData]: ...

    # skillsaw-exempt CQ-PARAM: The store interface of conformance/README.md sets these parameters
    def read_category(
        self,
        category: str,
        position: int = 1,
        batch_size: int = 1000,
        correlation: str | None = None,
        consumer_group_member: int | None = None,
        consumer_group_size: int | None = None,
    ) -> list[MessageData]: ...

    def last_message(self, stream_name: str) -> MessageData | None: ...

    def stream_version(self, stream_name: str) -> int | None: ...

    def message_by_id(self, id: str) -> MessageData | None: ...

    def read_by_causation(self, id: str) -> list[MessageData]: ...


class Transactional(Protocol):
    def transaction(self) -> AbstractContextManager[None]: ...


def capabilities(store: object) -> list[str]:
    method = getattr(store, "capabilities", None)
    return [str(name) for name in method()] if callable(method) else []


def all_messages(store: MessageStore, stream_name: str, batch_size: int = 500) -> Iterator[MessageData]:
    position = 0
    while True:
        batch = store.read_stream(stream_name, position=position, batch_size=batch_size)
        yield from batch
        if len(batch) < batch_size:
            return
        position = batch[-1].position + 1  # type: ignore[operator]


def check_expected_version(expected_version: int | None, current: int | None, stream_name: str) -> None:
    """Raises ExpectedVersionError when the version of a stream is not the expected version. An
    expected version of -1 means that the stream has no messages. None skips the check."""
    if expected_version is None:
        return
    expected = None if expected_version == -1 else expected_version
    if expected != current:
        raise ExpectedVersionError(f"The version of {stream_name} is {current}, not {expected_version}")
