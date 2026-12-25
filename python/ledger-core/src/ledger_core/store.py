"""Reads entities from a message store."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

from . import stream_name as streams
from .cache import Cache, CacheEntry
from .casing import camelize
from .entity import Entity
from .errors import LedgerError
from .message_data import MessageData
from .message_store import MessageStore
from .projection import Projection

SNAPSHOT_TYPE = "ledger.snapshot"

log = logging.getLogger("ledger")


@dataclass
class FetchInfo:
    version: int | None
    snapshot_used: bool
    snapshot_version: int | None


class EntityStore:
    """Reads entities. It starts from its cache, or from the last snapshot, and applies the
    events after it. It writes a snapshot after the interval of the entity class."""

    # skillsaw-exempt CQ-PARAM: The public options of an entity store
    def __init__(
        self,
        message_store: MessageStore,
        projection: type[Projection],
        category: str,
        cache: Cache | None = None,
        snapshots: bool = True,
        batch_size: int = 1000,
    ) -> None:
        self.message_store = message_store
        self.projection = projection
        self.category = camelize(category)
        self.cache = cache if cache is not None else Cache()
        self.snapshots = snapshots
        self.batch_size = batch_size

    @property
    def entity_class(self) -> type[Entity]:
        return self.projection.entity()

    def stream_name(self, entity_id: str) -> str:
        return streams.build(self.category, entity_id)

    def fetch(
        self,
        entity_id: str,
        *,
        use_cache: bool = True,
        snapshots: bool | None = None,
        schema_version: int | None = None,
    ) -> tuple[Any, int | None, FetchInfo]:
        """Gives the entity, its version (None when the stream has no messages) and the info.

        A cached entity is used only when the stream still has its last message, at its
        version. A transaction that rolled back, or a store that was cleared, makes the entry
        stale. The store then reads the entity again."""
        snapshots = self.snapshots if snapshots is None else snapshots
        stream = self.stream_name(entity_id)
        schema_version = schema_version or self.entity_class.schema_version
        state = self._from_cache(entity_id) if use_cache else None
        if state is None:
            state = self._from_store(entity_id, snapshots, schema_version)
        entity, version, snapshot_version, snapshot_used, last_id = state

        if snapshots and schema_version == self.entity_class.schema_version:
            snapshot_version = self._snapshot_when_due(entity_id, entity, version, snapshot_version)
        if use_cache and version is not None:
            self.cache.put(stream, entity, version, snapshot_version, last_id)
        return entity, version, FetchInfo(version, snapshot_used, snapshot_version)

    def replay(self, entity_id: str) -> list[tuple[MessageData, Any]]:
        """The entity after each message of the stream, with no cache and no snapshot: a list of
        (message data, entity) pairs. The inspector uses it."""
        entity = self.entity_class()
        position = 0
        pairs: list[tuple[MessageData, Any]] = []
        while True:
            batch = self.message_store.read_stream(self.stream_name(entity_id), position=position, batch_size=self.batch_size)
            for message in batch:
                self._apply_messages(entity, entity_id, [message], None, None)
                pairs.append((message, entity.copy()))
            if len(batch) < self.batch_size:
                return pairs
            position = batch[-1].position + 1  # type: ignore[operator]

    def _from_cache(self, entity_id: str) -> tuple[Any, ...] | None:
        """The state from the cache, or None. An entry that is stale goes out of the cache."""
        stream = self.stream_name(entity_id)
        entry = self.cache.get(stream)
        if entry is None:
            return None
        state = self._from_entry(entry, entity_id)
        if state is None:
            self.cache.delete(stream)
        return state

    def _from_entry(self, entry: CacheEntry, entity_id: str) -> tuple[Any, ...] | None:
        batch = self.message_store.read_stream(self.stream_name(entity_id), position=entry.version, batch_size=self.batch_size)
        if not batch or batch[0].id != entry.last_id:
            return None
        version, last_id = self._apply_messages(entry.entity, entity_id, batch[1:], entry.version, entry.last_id)
        if len(batch) == self.batch_size:
            version, last_id = self._apply_stream(entry.entity, entity_id, version, last_id)
        return entry.entity, version, entry.snapshot_version, False, last_id

    def _from_store(self, entity_id: str, snapshots: bool, schema_version: int) -> tuple[Any, ...]:
        entity = self.entity_class()
        version: int | None = None
        snapshot_version: int | None = None
        snapshot_used = False
        if snapshots:
            snapshot = self._read_snapshot(entity_id, schema_version)
            if snapshot is not None:
                entity, version = snapshot
                snapshot_version = version
                snapshot_used = True
        version, last_id = self._apply_stream(entity, entity_id, version, None)
        # After a snapshot with no newer events, the last message is the one at the snapshot version.
        if snapshot_used and last_id is None and version is not None:
            found = self.message_store.read_stream(self.stream_name(entity_id), position=version, batch_size=1)
            last_id = found[0].id if found else None
        return entity, version, snapshot_version, snapshot_used, last_id

    def _apply_stream(
        self, entity: Entity, entity_id: str, version: int | None, last_id: str | None
    ) -> tuple[int | None, str | None]:
        position = 0 if version is None else version + 1
        while True:
            batch = self.message_store.read_stream(self.stream_name(entity_id), position=position, batch_size=self.batch_size)
            version, last_id = self._apply_messages(entity, entity_id, batch, version, last_id)
            if len(batch) < self.batch_size:
                return version, last_id
            position = version + 1  # type: ignore[operator]

    def _apply_messages(
        self, entity: Entity, entity_id: str, messages: list[MessageData], version: int | None, last_id: str | None
    ) -> tuple[int | None, str | None]:
        command_stream = streams.command_stream(self.category, entity_id)
        projection = self.projection()
        for message in messages:
            projection(entity, message)
            self._track_command_position(entity, message, command_stream)
            version = message.position
            last_id = message.id
        return version, last_id

    @staticmethod
    def _track_command_position(entity: Entity, message: MessageData, command_stream: str) -> None:
        metadata = message.metadata
        if metadata.get("causationMessageStreamName") != command_stream:
            return
        position = metadata.get("causationMessagePosition")
        if position is not None and int(position) > entity.command_position:
            entity.command_position = int(position)

    def _snapshot_when_due(self, entity_id: str, entity: Entity, version: int | None, snapshot_version: int | None) -> int | None:
        """Writes a snapshot after the interval of the entity class. Gives the version of the last
        snapshot."""
        interval = self.entity_class.snapshot_every
        if not interval or version is None:
            return snapshot_version
        if version - (-1 if snapshot_version is None else snapshot_version) < interval:
            return snapshot_version
        self._write_snapshot(entity_id, entity, version)
        return version

    def _read_snapshot(self, entity_id: str, schema_version: int) -> tuple[Entity, int] | None:
        message = self.message_store.last_message(streams.snapshot_stream(self.category, entity_id))
        if message is None or message.type != SNAPSHOT_TYPE or message.schema_version != schema_version:
            return None
        entity = self.entity_class.from_data(message.data.get("entity"))
        entity.command_position = int(message.data.get("commandPosition", -1))
        return entity, int(message.data["version"])

    def _write_snapshot(self, entity_id: str, entity: Entity, version: int) -> None:
        data = {"entity": entity.to_data(), "version": version, "commandPosition": entity.command_position}
        metadata = {"schemaVersion": self.entity_class.schema_version}
        try:
            self.message_store.write(
                [MessageData(type=SNAPSHOT_TYPE, data=data, metadata=metadata)], streams.snapshot_stream(self.category, entity_id)
            )
        except LedgerError as error:
            log.warning("[ledger] the snapshot of %s was not written: %s", self.stream_name(entity_id), error)
