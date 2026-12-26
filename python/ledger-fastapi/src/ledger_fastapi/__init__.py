"""Ledger for FastAPI.

Commands run through the command router of Scribe. The Ledger router adds:

    GET /ledger/commands/{id}              the result of a command (the Location of a command)
    GET /ledger/presenters/{name}/{id}     a presenter of an entity

and the Dovetail topics `ledger.command.<id>` and `ledger.entity.<stream name>`::

    ledger = Ledger(session_factory=SessionLocal, handlers=[PointsHandler], presenters=[ACCOUNT],
                    get_user=current_user)
    scribe = Scribe(session_factory=SessionLocal, get_user=current_user)
    ledger.register(scribe)
    scribe.mount(app, prefix="/scribe")
    ledger.mount(app, prefix="/ledger")

The routes are async. The core is sync: the routes run it in the thread pool, as Scribe does.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable
from contextlib import AbstractContextManager, nullcontext
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from fastapi import APIRouter, Depends, FastAPI
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from scribe_fastapi import Command as ScribeCommand
from scribe_fastapi import Registry, RunContext, Scribe, ScribeError, current_command
from sqlalchemy.orm import Session

from ledger_core import (
    Clock,
    Command,
    Handler,
    Host,
    Inspector,
    MessageStore,
    NullPublisher,
    Presenter,
    Process,
    Publisher,
    Result,
    Runtime,
    View,
    camelize,
    command_topic,
    contract,
    entity_topic,
)
from ledger_core import stream_name as streams
from ledger_core.message import format_time
from ledger_core.message_data import MessageData

from .publishers import AfterCommitPublisher
from .schema import LedgerTables, create_tables, drop_tables, ledger_tables
from .store import SqlAlchemyStore, immediate_transactions

__version__ = "0.2.0"

__all__ = [
    "Ledger",
    "LedgerScribeCommand",
    "LedgerTables",
    "SqlAlchemyStore",
    "create_tables",
    "drop_tables",
    "immediate_transactions",
    "ledger_tables",
]


def default_user_id(user: Any) -> str | None:
    """The actor of Scribe for FastAPI: the `id` of the user, or the user. None for a user with no ID."""
    value = getattr(user, "id", user)
    return None if value is None else str(value)


def _sent_by(command: MessageData | None, uid: str | None) -> bool:
    """True when the command has a user, and `uid` is the ID of that user."""
    sender = command.metadata.get("userId") if command is not None else None
    return bool(uid) and sender is not None and str(sender) == uid


@dataclass
class LedgerScribeCommand(ScribeCommand):
    """A Scribe command that sends a Ledger command."""

    ledger_type: str = ""


class Ledger:
    """Ledger in one FastAPI app: the runtime, the Scribe commands and the router."""

    # skillsaw-exempt CQ-PARAM: The public options of an app, each one keyword-only
    def __init__(
        self,
        *,
        session_factory: Callable[[], Session],
        handlers: Iterable[type[Handler]],
        get_user: Callable[..., Any],
        presenters: Iterable[Presenter] = (),
        views: Iterable[type[View]] = (),
        processes: Iterable[type[Process]] = (),
        clocks: Iterable[type[Clock]] = (),
        user_id: Callable[[Any], str | None] = default_user_id,
        publisher: Publisher | None = None,
        store: MessageStore | None = None,
        table_name: str = "ledger_messages",
        max_attempts: int = 3,
        inspect_allowed: Callable[[Any], bool] | None = None,
    ) -> None:
        self.store: MessageStore = store if store is not None else SqlAlchemyStore(session_factory, table_name)
        self.runtime = Runtime(
            self.store,
            handlers=handlers,
            presenters=presenters,
            views=views,
            processes=processes,
            clocks=clocks,
            publisher=AfterCommitPublisher(self.store, publisher or NullPublisher()),
            max_attempts=max_attempts,
        )
        self.get_user = get_user
        self.user_id = user_id
        # The policy of the inspect routes. The default allows no user: the routes show each
        # message and entity, so allow only admins.
        self.inspect_allowed: Callable[[Any], bool] = inspect_allowed or (lambda _user: False)
        self.prefix = "/ledger"
        self.router = self._router()

    # --- Scribe ----------------------------------------------------------------------------------

    def register(self, scribe: Scribe | Registry) -> list[LedgerScribeCommand]:
        """Adds a Scribe command for each command of the handlers, in place of the Ledger commands
        of the last registration."""
        registry: Registry = scribe.config.registry if isinstance(scribe, Scribe) else scribe
        for key, existing in list(registry.commands.items()):
            if isinstance(existing, LedgerScribeCommand):
                del registry.commands[key]
        commands = [self.scribe_command(command_class) for command_class in self.runtime.command_classes]
        for command in commands:
            registry.commands[command.id] = command
        return commands

    def scribe_command(self, command_class: type[Command]) -> LedgerScribeCommand:
        """The Scribe command of a Ledger command. The Scribe ID is the message type, and the
        arguments schema comes from the fields. The message ID is the `X-Command-Client-Id` of
        the request (idempotence check 1)."""
        type_name = command_class.message_type()

        def run(ctx: RunContext) -> dict[str, Any]:
            opened = current_command()
            uid = self.user_id(ctx.user)
            values = dict(ctx.args)
            if command_class.entity_from and command_class.id_field:
                values[camelize(command_class.id_field)] = str(ctx.context[command_class.entity_from])
            with self._bound(ctx.session):
                result = self.runtime.send_command(
                    type_name,
                    data=values,
                    id=opened.client_id if opened else None,
                    metadata={"userId": uid} if uid else {},
                )
                if result.replayed:
                    self._check_replay(result, type_name, uid)
            return self.response(result)

        return LedgerScribeCommand(
            id=type_name,
            title=command_class.title or type_name,
            run=run,
            needs=command_class.all_needs(),
            arguments=command_class.arguments_schema(),
            allowed=command_class.is_allowed,
            ledger_type=type_name,
        )

    def _bound(self, session: Session | None) -> AbstractContextManager[Any]:
        """Writes in the session of the Scribe run, so the events and the run commit together."""
        if session is not None and isinstance(self.store, SqlAlchemyStore):
            return self.store.bind(session)
        return nullcontext()

    def _check_replay(self, result: Result, type_name: str, uid: str | None) -> None:
        """A client ID that names a command of another user, or of another type, gets a 409 with
        the code bad-header. The Rails, Django and Node packages answer the same."""
        command = self.store.message_by_id(result.command_id)
        if command is not None and command.type == type_name and _sent_by(command, uid):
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

    # --- Answers and policies ------------------------------------------------------------------

    def location(self, command_id: str) -> str:
        return f"{self.prefix}/commands/{command_id}"

    def response(self, result: Result) -> dict[str, Any]:
        """The body of a run: the result, the topic and the location."""
        return {**result.as_json(), "topic": command_topic(result.command_id), "location": self.location(result.command_id)}

    def command_allowed(self, user: Any, command_id: str) -> bool:
        """True when the user sent the command."""
        return _sent_by(self.store.message_by_id(command_id), self.user_id(user))

    def entity_allowed(self, user: Any, stream_name: str) -> bool:
        """True when a presenter of the category of the stream allows the user."""
        category, entity_id = streams.category(stream_name), streams.id(stream_name)
        if entity_id is None:
            return False
        return any(
            presenter.category == category and presenter.allowed(user, entity_id)
            for presenter in self.runtime.presenters.values()
        )

    def authorize_topic(self, user: Any, room: str, action: str = "join") -> bool | None:
        """The policy of the Ledger topics, for the `authorize` hook of a Dovetail server. Gives
        None for a room that is not a Ledger topic. The server writes the topics: a client only
        joins them."""
        command_prefix, entity_prefix = command_topic(""), entity_topic("")
        if not (room.startswith(command_prefix) or room.startswith(entity_prefix)):
            return None
        if action != "join":
            return False
        if room.startswith(command_prefix):
            return self.command_allowed(user, room.removeprefix(command_prefix))
        return self.entity_allowed(user, room.removeprefix(entity_prefix))

    # --- Routes --------------------------------------------------------------------------------

    def mount(self, app: FastAPI, prefix: str = "/ledger") -> None:
        self.prefix = prefix
        app.include_router(self.router, prefix=prefix)

    def _router(self) -> APIRouter:
        router = APIRouter()
        user_dependency = Depends(self.get_user)

        @router.get("/commands/{id}")
        async def command(id: str, user: Any = user_dependency) -> JSONResponse:
            """The result of a command. Only the user who sent the command can read it. Another
            command ID gives 404, so the answer does not tell which IDs exist."""
            return await run_in_threadpool(self._command, user, id)

        @router.get("/presenters/{name}/{id}")
        async def presenter(name: str, id: str, user: Any = user_dependency) -> JSONResponse:
            """A presenter of one entity, with the version of the entity stream."""
            return await run_in_threadpool(self._presenter, user, name, id)

        @router.get("/inspect/categories/{category}")
        async def inspect_category(category: str, user: Any = user_dependency) -> JSONResponse:
            """The streams of a category, for <LedgerInspector>."""
            return await run_in_threadpool(self._inspect_category, user, category)

        @router.get("/inspect/streams/{name}")
        async def inspect_stream(
            name: str, position: str | None = None, limit: str | None = None, user: Any = user_dependency
        ) -> JSONResponse:
            """The messages of a stream, with the entity after each message."""
            return await run_in_threadpool(self._inspect_stream, user, name, position, limit)

        return router

    def _inspect_category(self, user: Any, category: str) -> JSONResponse:
        if not self.inspect_allowed(user):
            return _error(403, "forbidden", "Not allowed")
        return JSONResponse(Inspector(self.runtime).category_document(category))

    def _inspect_stream(self, user: Any, name: str, position: str | None, limit: str | None) -> JSONResponse:
        if not self.inspect_allowed(user):
            return _error(403, "forbidden", "Not allowed")
        if "-" not in name:
            return _error(404, "not-found", "Not found")
        try:
            first = int(position) if position else None
            count = min(max(int(limit or 100), 1), 1000)
        except ValueError:
            return _error(400, "bad-request", "Not a number")
        return JSONResponse(Inspector(self.runtime).stream_document(name, position=first, limit=count))

    def _command(self, user: Any, id: str) -> JSONResponse:
        if not self.command_allowed(user, id):
            return _error(404, "not-found", "Not found")
        return JSONResponse(self.response(self.runtime.result(id)))

    def _presenter(self, user: Any, name: str, id: str) -> JSONResponse:
        found = self.runtime.presenters.get(name)
        if found is None:
            return _error(404, "not-found", "Not found")
        if not found.allowed(user, id):
            return _error(403, "forbidden", "Not allowed")
        entity, version, _info = self.runtime.store_for(found.category).fetch(id)
        return _PresenterResponse(
            {
                "name": found.name,
                "id": id,
                "streamName": streams.build(found.category, id),
                "version": None if version is None else str(version),
                "data": found(entity, self.runtime.clock()),
            }
        )

    # --- Processes -----------------------------------------------------------------------------

    def host(self, name: str = "host", group_member: int | None = None, group_size: int | None = None) -> Host:
        """The consumers (commands, async views, processes) and the clocks. Run them in their own
        process."""
        return Host(self.runtime, name=name, group_member=group_member, group_size=group_size)

    def rebuild_view(self, name: str) -> int:
        """Clears a view and applies each event again, in one transaction. Gives the count of the
        events applied."""
        return self.runtime.rebuild_view(name)

    def contract(self) -> dict[str, Any]:
        return contract(self.runtime, f"ledger-fastapi {__version__}")


def _json_text(value: Any) -> str:
    """The text of a value that JSON does not have: a time as in the metadata of a message, or a
    date. The other server packages answer with the same text."""
    if isinstance(value, datetime):
        return format_time(value)
    if isinstance(value, date):
        return value.isoformat()
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


class _PresenterResponse(JSONResponse):
    """A JSON answer that can have times and dates: a presenter gives the fields of an entity."""

    def render(self, content: Any) -> bytes:
        return json.dumps(content, ensure_ascii=False, allow_nan=False, separators=(",", ":"), default=_json_text).encode("utf-8")


def _error(status: int, code: str, title: str) -> JSONResponse:
    return JSONResponse({"errors": [{"status": str(status), "code": code, "title": title}]}, status_code=status)
