"""The CloudEvents 1.0 form of a message, for other systems (conformance/README.md)."""

from __future__ import annotations

from datetime import UTC
from typing import Any

from .message_data import MessageData


def to_cloud_event(message: MessageData, source: str) -> dict[str, Any]:
    """Gives the CloudEvents form of a message::

    to_cloud_event(message_data, source="https://example.com/ledger")
    """
    metadata = message.metadata or {}
    event: dict[str, Any] = {
        "specversion": "1.0",
        "id": message.id,
        "source": source,
        "type": message.type,
        "subject": message.stream_name,
        "time": message.time.astimezone(UTC).isoformat().replace("+00:00", "Z") if message.time else None,
        "datacontenttype": "application/json",
        "data": message.data,
        "ledgerposition": None if message.position is None else str(message.position),
        "ledgerglobalposition": None if message.global_position is None else str(message.global_position),
        "ledgercausationid": metadata.get("causationMessageId"),
        "ledgercorrelation": metadata.get("correlationStreamName"),
    }
    if message.schema_version != 1:
        event["ledgerschemaversion"] = str(message.schema_version)
    return {key: value for key, value in event.items() if value is not None}
