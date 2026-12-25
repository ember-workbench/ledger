"""Ledger for Django.

Commands run through the command server of Scribe. The app adds:

    GET /ledger/commands/<id>              the result of a command (the Location of a command)
    GET /ledger/presenters/<name>/<id>     a presenter of an entity

and the Dovetail topics `ledger.command.<id>` and `ledger.entity.<stream name>`::

    INSTALLED_APPS = [..., "scribe_django", "ledger_django"]
    LEDGER = {"HANDLERS": ["points.ledger.AccountHandler"], "PRESENTERS": ["points.ledger.ACCOUNT"]}

    urlpatterns = [
        path("scribe/", include("scribe_django.urls")),
        path("ledger/", include("ledger_django.urls")),
    ]
"""

from __future__ import annotations

import threading
from typing import Any

from ledger_core import Result, Runtime, command_topic, entity_topic
from ledger_core import stream_name as streams
from ledger_core.message_data import MessageData

__version__ = "0.1.0"

_lock = threading.Lock()
_runtime: Runtime | None = None


def runtime() -> Runtime:
    """The runtime of the app. A change of the LEDGER setting makes a new one."""
    global _runtime
    with _lock:
        if _runtime is None:
            from .conf import ledger_settings
            from .publishers import AfterCommitPublisher

            options = ledger_settings()
            extra: dict[str, Any] = {"clock": options.clock} if options.clock else {}
            _runtime = Runtime(
                options.store(),
                handlers=options.handlers,
                presenters=options.presenters,
                views=options.views,
                processes=options.processes,
                clocks=options.clocks,
                publisher=AfterCommitPublisher(options.publisher, using=options.database),
                max_attempts=options.max_attempts,
                **extra,
            )
        return _runtime


def reset() -> None:
    global _runtime
    with _lock:
        _runtime = None


def user_id(user: Any) -> str | None:
    from .conf import ledger_settings

    value = ledger_settings().user_id(user)
    return None if value is None else str(value)


def location(command_id: str) -> str:
    """The path of the result of a command."""
    from django.urls import NoReverseMatch, reverse

    try:
        return reverse("ledger:command", args=[command_id])
    except NoReverseMatch:
        return f"/ledger/commands/{command_id}"


def response(result: Result) -> dict[str, Any]:
    """The body of a run: the result, the topic and the location."""
    return {**result.as_json(), "topic": command_topic(result.command_id), "location": location(result.command_id)}


def sent_by(command: MessageData | None, uid: str | None) -> bool:
    """True when the command has a user, and `uid` is the ID of that user."""
    sender = command.metadata.get("userId") if command is not None else None
    return bool(uid) and sender is not None and str(sender) == uid


def command_allowed(user: Any, command_id: str) -> bool:
    """True when the user sent the command."""
    return sent_by(runtime().message_store.message_by_id(command_id), user_id(user))


def entity_allowed(user: Any, stream_name: str) -> bool:
    """True when a presenter of the category of the stream allows the user."""
    category = streams.category(stream_name)
    entity_id = streams.id(stream_name)
    if entity_id is None:
        return False
    return any(
        presenter.category == category and presenter.allowed(user, entity_id) for presenter in runtime().presenters.values()
    )


def authorize_topic(user: Any, room: str, action: str = "join") -> bool | None:
    """The policy of the Ledger topics, for the `authorize` hook of a Dovetail server. Gives
    None for a room that is not a Ledger topic. The server writes the topics: a client only
    joins them."""
    command_prefix, entity_prefix = command_topic(""), entity_topic("")
    if not (room.startswith(command_prefix) or room.startswith(entity_prefix)):
        return None
    if action != "join":
        return False
    if room.startswith(command_prefix):
        return command_allowed(user, room.removeprefix(command_prefix))
    return entity_allowed(user, room.removeprefix(entity_prefix))
