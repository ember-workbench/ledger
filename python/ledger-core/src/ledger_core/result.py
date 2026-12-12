"""The result of one command."""

from __future__ import annotations

import dataclasses
from dataclasses import dataclass, field
from typing import Any

from .message_data import MessageData


@dataclass(frozen=True)
class Result:
    """The result of one command.

    status: accepted, rejected, pending (not handled yet), unfinished (direct mode: the handling
    did not finish in the request; a consumer finishes it) or not_found."""

    command_id: str
    status: str
    events: list[MessageData] = field(default_factory=list)
    reason: str | None = None
    replayed: bool = False
    attempts: int = 0

    @property
    def accepted(self) -> bool:
        return self.status == "accepted"

    @property
    def rejected(self) -> bool:
        return self.status == "rejected"

    @property
    def finished(self) -> bool:
        return self.status in ("accepted", "rejected")

    def with_(self, **values: Any) -> Result:
        return dataclasses.replace(self, **values)

    def as_json(self) -> dict[str, Any]:
        """The form for the wire and for topics: camelCase keys, positions as strings."""
        return {
            "commandId": self.command_id,
            "status": self.status,
            "reason": self.reason,
            "replayed": self.replayed,
            "events": [
                {
                    "id": event.id,
                    "type": event.type,
                    "streamName": event.stream_name,
                    "position": str(event.position),
                    "globalPosition": str(event.global_position),
                    "data": event.data,
                }
                for event in self.events
            ],
        }
