"""The stored form of one message (conformance/README.md)."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from . import stream_name as streams


@dataclass
class MessageData:
    """One message in its stored form. `data` and `metadata` have camelCase string keys."""

    type: str
    data: dict[str, Any] = field(default_factory=dict)
    metadata: dict[str, Any] = field(default_factory=dict)
    id: str = field(default_factory=lambda: str(uuid.uuid4()))
    stream_name: str | None = None
    position: int | None = None
    global_position: int | None = None
    time: datetime | None = None

    @property
    def category(self) -> str:
        return streams.category(self.stream_name or "")

    @property
    def schema_version(self) -> int:
        return int(self.metadata.get("schemaVersion") or 1)

    @property
    def causation_id(self) -> str | None:
        return self.metadata.get("causationMessageId")


def json_copy(value: Any) -> Any:
    """A deep copy through JSON, as a database keeps it."""
    return json.loads(json.dumps(value if value is not None else {}))
