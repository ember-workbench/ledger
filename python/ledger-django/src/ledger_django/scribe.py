"""The Scribe commands of the Ledger commands.

The app makes one Scribe command for each command of the handlers, and adds it to the Scribe
registry. The Scribe ID is the message type, and the arguments schema comes from the fields of
the command. Scribe checks the policy, the needs and the arguments. Then the run sends the
command to the runtime. The message ID is the `X-Command-Client-Id` of the request (idempotence
check 1). The result of the run is the Ledger result, with the topic and the location.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from scribe_django import Command as ScribeCommand
from scribe_django import Registry, RunContext, ScribeError, current_command

import ledger_django
from ledger_core import Command, Result, camelize


@dataclass
class LedgerScribeCommand(ScribeCommand):
    """A Scribe command that sends a Ledger command."""

    ledger_type: str = ""


def scribe_command(command_class: type[Command]) -> LedgerScribeCommand:
    type_name = command_class.message_type()

    def run(ctx: RunContext) -> dict[str, Any]:
        opened = current_command()
        uid = ledger_django.user_id(ctx.user)
        result = ledger_django.runtime().send_command(
            type_name,
            data=_data(command_class, ctx),
            id=opened.client_id if opened else None,
            metadata={"userId": uid} if uid else {},
        )
        if result.replayed:
            _check_replay(result, type_name, uid)
        return ledger_django.response(result)

    return LedgerScribeCommand(
        id=type_name,
        title=command_class.title or type_name,
        run=run,
        needs=command_class.all_needs(),
        arguments=command_class.arguments_schema(),
        allowed=command_class.is_allowed,
        ledger_type=type_name,
    )


def _data(command_class: type[Command], ctx: RunContext) -> dict[str, Any]:
    """The data of the message: the arguments, and the entity ID from the context."""
    values = dict(ctx.args)
    key = command_class.entity_from
    if key and command_class.id_field:
        values[camelize(command_class.id_field)] = str(ctx.context[key])
    return values


def _check_replay(result: Result, type_name: str, uid: str | None) -> None:
    """A client ID that names a command of another user, or of another type, gets a 409 with the
    code bad-header. The user does not get that result. The Rails and Node packages answer the
    same."""
    command = ledger_django.runtime().message_store.message_by_id(result.command_id)
    if command is not None and command.type == type_name and str(command.metadata.get("userId")) == str(uid):
        return
    raise ScribeError(
        409,
        [
            {
                "status": "409",
                "code": "bad-header",
                "title": "The client ID names another command",
                "detail": "Send a new X-Command-Client-Id.",
                "source": {"header": "X-Command-Client-Id"},
            }
        ],
    )


def scribe_registry() -> Registry:
    from scribe_django.conf import config

    registry: Registry = config().registry
    return registry


def register(registry: Registry | None = None) -> list[LedgerScribeCommand]:
    """Adds the Scribe commands to the registry, in place of the Ledger commands of the last
    registration."""
    registry = registry or scribe_registry()
    for key, existing in list(registry.commands.items()):
        if isinstance(existing, LedgerScribeCommand):
            del registry.commands[key]
    commands = [scribe_command(command_class) for command_class in ledger_django.runtime().command_classes]
    for command in commands:
        registry.commands[command.id] = command
    return commands
