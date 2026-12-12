"""The entities that a process has read."""

from __future__ import annotations

import threading
from collections import OrderedDict
from dataclasses import dataclass

from .entity import Entity


@dataclass
class CacheEntry:
    entity: Entity
    version: int
    snapshot_version: int | None
    last_id: str | None


class Cache:
    """The entities that a process has read, by stream name, with their versions and the ID of
    the last message. It keeps a copy and gives a copy, so a handler cannot change a cached
    entity. The oldest entries go first when it is full."""

    def __init__(self, limit: int = 10_000) -> None:
        self.limit = limit
        self._entries: OrderedDict[str, CacheEntry] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, stream_name: str) -> CacheEntry | None:
        with self._lock:
            entry = self._entries.get(stream_name)
            if entry is None:
                return None
            self._entries.move_to_end(stream_name)
            return CacheEntry(entry.entity.copy(), entry.version, entry.snapshot_version, entry.last_id)

    def put(self, stream_name: str, entity: Entity, version: int, snapshot_version: int | None, last_id: str | None) -> None:
        with self._lock:
            self._entries.pop(stream_name, None)
            self._entries[stream_name] = CacheEntry(entity.copy(), version, snapshot_version, last_id)
            while len(self._entries) > self.limit:
                self._entries.popitem(last=False)

    def delete(self, stream_name: str) -> None:
        with self._lock:
            self._entries.pop(stream_name, None)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
