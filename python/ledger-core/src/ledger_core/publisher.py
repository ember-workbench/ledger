"""Publishers send results and entity changes on topics.

The topics are `ledger.command.<id>` and `ledger.entity.<stream name>`. A Dovetail publisher sends
them to the Ember app as JSON:API documents."""

from __future__ import annotations

import threading
from typing import Any, Protocol


def command_topic(command_id: str) -> str:
    return f"ledger.command.{command_id}"


def entity_topic(stream_name: str) -> str:
    return f"ledger.entity.{stream_name}"


class Publisher(Protocol):
    def publish(self, topic: str, payload: dict[str, Any]) -> None: ...


class NullPublisher:
    """Publishes nothing."""

    def publish(self, topic: str, payload: dict[str, Any]) -> None:
        return None


class MemoryPublisher:
    """Keeps each publication in a list. For tests."""

    def __init__(self) -> None:
        self.publications: list[tuple[str, dict[str, Any]]] = []
        self._lock = threading.Lock()

    def publish(self, topic: str, payload: dict[str, Any]) -> None:
        with self._lock:
            self.publications.append((topic, payload))

    def on(self, topic: str) -> list[dict[str, Any]]:
        with self._lock:
            return [payload for name, payload in self.publications if name == topic]


def topic_document(topic: str, payload: dict[str, Any]) -> dict[str, Any]:
    """The JSON:API document of a topic: `ledger-command-results` or `ledger-entity-changes`."""
    prefix = command_topic("")
    if topic.startswith(prefix):
        return {"data": {"type": "ledger-command-results", "id": topic[len(prefix) :], "attributes": payload}}
    return {"data": {"type": "ledger-entity-changes", "id": topic[len(entity_topic("")) :], "attributes": payload}}


class DovetailPublisher:
    """Sends each topic as a JSON:API document to `send(room, document)`: for example a function
    that posts to the publish route of a Dovetail server."""

    def __init__(self, send: Any) -> None:
        self.send = send

    def publish(self, topic: str, payload: dict[str, Any]) -> None:
        self.send(topic, topic_document(topic, payload))
