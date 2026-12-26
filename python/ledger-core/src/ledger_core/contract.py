"""Builds ledger-contract.json (conformance/contract.schema.json)."""

from __future__ import annotations

import json
from typing import Any

from .casing import camelize
from .message import Command, Event
from .runtime import Runtime

FORMAT = 1


def contract(runtime: Runtime, server: str | None = None) -> dict[str, Any]:
    from . import __version__

    return {
        "format": FORMAT,
        "server": server or f"ledger-py-core {__version__}",
        "commands": [_command(command_class) for command_class in runtime.command_classes],
        "events": [
            {
                "type": event.message_type(),
                "schemaVersion": event.schema_version,
                "fields": event.contract_fields(),
                "schema": event.json_schema(),
            }
            for event in _event_classes(runtime)
        ],
        "presenters": [
            {"name": presenter.name, "category": presenter.category, "fields": presenter.contract_fields()}
            for presenter in runtime.presenters.values()
        ],
        "topics": {"command": "ledger.command.{id}", "entity": "ledger.entity.{streamName}"},
    }


def _command(command_class: type[Command]) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "type": command_class.message_type(),
        "category": command_class.category,
        "idField": camelize(command_class.id_field or ""),
        "mode": command_class.mode,
        "fields": command_class.contract_fields(),
        "schema": command_class.json_schema(),
        "rejections": [
            {"event": rejection.event.message_type(), "reasons": rejection.reasons} for rejection in command_class.rejections()
        ],
    }
    if command_class.title:
        entry["title"] = command_class.title
    if command_class.entity_from:
        entry["entityFrom"] = command_class.entity_from
    if command_class.reserve:
        entry["reservation"] = {"category": command_class.reserve.category, "field": camelize(command_class.reserve.field)}
    return entry


def _event_classes(runtime: Runtime) -> list[type[Event]]:
    """The events of the projections, then the rejections of the commands, each one time."""
    event_classes: list[type[Event]] = []
    for handler in runtime.handlers:
        event_classes.extend(handler.projection.event_classes())
    for command_class in runtime.command_classes:
        event_classes.extend(rejection.event for rejection in command_class.rejections())
    return list(dict.fromkeys(event_classes))


def contract_json(runtime: Runtime, server: str | None = None) -> str:
    return json.dumps(contract(runtime, server), indent=2)
