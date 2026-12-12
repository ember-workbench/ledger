"""Reads the message store for people: the CLI and the inspect routes use it."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from . import stream_name as streams
from .casing import camelize
from .message_data import MessageData
from .store import SNAPSHOT_TYPE

if TYPE_CHECKING:
    from .runtime import Runtime

DROPPED_TYPE = "ledger.snapshot_dropped"


def format_time(time: datetime | None) -> str | None:
    if time is None:
        return None
    return time.astimezone(UTC).isoformat().replace("+00:00", "Z")


def message_json(message: MessageData) -> dict[str, Any]:
    """The wire form of one message. Positions are strings."""
    return {
        "id": message.id,
        "type": message.type,
        "streamName": message.stream_name,
        "position": None if message.position is None else str(message.position),
        "globalPosition": None if message.global_position is None else str(message.global_position),
        "time": format_time(message.time),
        "data": message.data,
        "metadata": message.metadata,
    }


class Inspector:
    """Each method gives the wire form, with positions and versions as strings::

        inspector = Inspector(runtime)
        inspector.streams("account")         # [{"streamName": "account-1", "version": "3", ...}]
        inspector.read("account-1")          # the messages of a stream
        inspector.replay("account-1")        # the entity after each message
        inspector.drop_snapshots("account")  # the store does not use the snapshots after this

    ``streams`` and a read of a category read the whole category. Use them on a test database,
    or with a category that is not large."""

    def __init__(self, runtime: Runtime, batch_size: int = 1000) -> None:
        self.runtime = runtime
        self.batch_size = batch_size

    @property
    def message_store(self) -> Any:
        return self.runtime.message_store

    def streams(self, category: str) -> list[dict[str, Any]]:
        """The streams of a category, in the order of their first message."""
        found: dict[str, MessageData] = {}
        for message in self._each_in_category(category):
            found[message.stream_name or ""] = message
        return [
            {"streamName": last.stream_name, "version": str(last.position), "type": last.type, "time": format_time(last.time)}
            for last in found.values()
        ]

    def read(self, name: str, position: int | None = None, limit: int = 100) -> list[dict[str, Any]]:
        """The messages of a stream from a position, or of a category from a global position when
        the name has no "-"."""
        if "-" in name:
            messages = self.message_store.read_stream(name, position=position or 0, batch_size=limit)
        else:
            messages = self.message_store.read_category(name, position=position or 1, batch_size=limit)
        return [message_json(message) for message in messages]

    def replay(self, stream_name: str) -> list[dict[str, Any]]:
        """The entity of an entity stream after each message, with no cache and no snapshot."""
        store = self.runtime.store_for(streams.category(stream_name))
        return [
            {"position": str(message.position), "type": message.type, "entity": entity.to_data()}
            for message, entity in store.replay(streams.id(stream_name) or "")
        ]

    def stream_document(self, name: str, position: int | None = None, limit: int = 100) -> dict[str, Any]:
        """The answer of the inspect route of a stream: the messages, and the replay when the
        stream is the stream of an entity of a handler."""
        category = streams.category(name)
        is_entity = any(handler.category == category for handler in self.runtime.handlers)
        return {
            "streamName": name,
            "messages": self.read(name, position=position, limit=limit),
            "entities": self.replay(name) if is_entity else None,
        }

    def category_document(self, category: str) -> dict[str, Any]:
        """The answer of the inspect route of a category."""
        return {"category": category, "streams": self.streams(category)}

    def drop_snapshots(self, category: str, entity_id: str | None = None) -> int:
        """Writes a ledger.snapshot_dropped message to each snapshot stream of the category, or of
        one entity, that ends with a snapshot. The store then reads the full stream, and writes a
        new snapshot. Gives the count of the streams."""
        category = camelize(category)
        if entity_id is not None:
            names = [streams.snapshot_stream(category, entity_id)]
        else:
            names = [row["streamName"] for row in self.streams(streams.category(streams.snapshot_stream(category, "id")))]
        count = 0
        for name in names:
            last = self.message_store.last_message(name)
            if last is None or last.type != SNAPSHOT_TYPE:
                continue
            self.message_store.write([MessageData(type=DROPPED_TYPE, data={"version": last.data.get("version")})], name)
            count += 1
        return count

    def _each_in_category(self, category: str) -> Iterator[MessageData]:
        position = 1
        while True:
            batch = self.message_store.read_category(category, position=position, batch_size=self.batch_size)
            yield from batch
            if len(batch) < self.batch_size:
                return
            position = batch[-1].global_position + 1
