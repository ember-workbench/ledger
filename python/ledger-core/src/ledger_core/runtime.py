"""Sends commands, handles them, and gives their results."""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from typing import Any, cast

from . import stream_name as streams
from .cache import Cache
from .casing import camelize
from .clock import Clock
from .consumer import Consumer
from .errors import ConfigurationError, DuplicateMessageIdError, ExpectedVersionError, UnknownMessageTypeError
from .handler import Handler
from .message import Command, follow_metadata, format_time
from .message_data import MessageData, json_copy
from .message_store import MessageStore, Transactional, capabilities
from .presenter import Presenter
from .process import Process
from .publisher import NullPublisher, Publisher, command_topic, entity_topic
from .result import Result
from .store import SNAPSHOT_TYPE, EntityStore
from .view import View

HANDLED_TYPE = "ledger.handled"
RESERVED_TYPE = "ledger.reserved"
INTERNAL_TYPES = (HANDLED_TYPE, RESERVED_TYPE, SNAPSHOT_TYPE)

log = logging.getLogger("ledger")


class Runtime:
    """Sends commands, handles them, and gives their results.

    Each command goes through four idempotence checks. A handler cannot turn them off:

    1. The message ID. The store refuses a second command with the same ID. The runtime gives
       the result of the first command.
    2. The command position. Each handled command writes a `ledger.handled` marker with the
       events, and the entity keeps the position of its last handled command. A command at or
       before that position does not run again. Commands of one entity run in the order of
       their command stream: a direct command first handles the earlier commands of its entity.
    3. Reservation streams. A command with a business key writes `<category>-<key>` with
       expected version -1. A second command with the same key is rejected.
    4. The expected version. The events of a command are written with the version of the
       entity that the handler read. On a conflict, the handler runs again, up to
       `max_attempts` times.
    """

    # skillsaw-exempt CQ-PARAM: The public options of a runtime
    def __init__(
        self,
        message_store: MessageStore,
        handlers: Iterable[type[Handler]],
        presenters: Iterable[Presenter] = (),
        views: Iterable[type[View]] = (),
        processes: Iterable[type[Process]] = (),
        clocks: Iterable[type[Clock]] = (),
        publisher: Publisher | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        max_attempts: int = 3,
        cache: Cache | None = None,
        snapshots: bool = True,
    ) -> None:
        self.message_store = message_store
        self.handlers = list(handlers)
        self.presenters = {presenter.name: presenter for presenter in presenters}
        self.views = list(views)
        self.processes = list(processes)
        self.clocks = list(clocks)
        self.publisher: Publisher = publisher or NullPublisher()
        self.clock = clock
        self.max_attempts = max_attempts
        self.cache = cache if cache is not None else Cache()
        self.snapshots = snapshots
        #: A test hook: it gets the stream name before each write of the events of a command.
        self.before_entity_write: Callable[[str], None] | None = None
        self._commands: dict[str, tuple[type[Handler], type[Command]]] = {}
        self._stores: dict[str, EntityStore] = {}
        self._add_commands()
        self._check_inline_views()

    def _add_commands(self) -> None:
        for handler_class in self.handlers:
            for type_name, (command_class, _name) in handler_class.handlers.items():
                self._commands[type_name] = (handler_class, command_class)

    def _check_inline_views(self) -> None:
        if any(view.is_inline() for view in self.views) and "transaction" not in capabilities(self.message_store):
            raise ConfigurationError("Inline views need a message store with transactions")

    @property
    def command_classes(self) -> list[type[Command]]:
        return [command_class for _handler, command_class in self._commands.values()]

    def command_class(self, type_name: str) -> type[Command]:
        return self._command_entry(type_name)[1]

    def store_for(self, category: str) -> EntityStore:
        category = camelize(category)
        if category not in self._stores:
            handler_class = next((handler for handler in self.handlers if handler.category == category), None)
            if handler_class is None:
                raise ConfigurationError(f"No handler has the category {category}")
            self._stores[category] = EntityStore(
                self.message_store, handler_class.projection, category, cache=self.cache, snapshots=self.snapshots
            )
        return self._stores[category]

    def send_command(
        self,
        command: Command | str,
        *,
        data: dict[str, Any] | None = None,
        id: str | None = None,
        mode: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> Result:
        """Sends a command: a Command, or a type and its data in the stored form::

            runtime.send_command(Deposit(account_id="1", deposit_id="d", amount=5))
            runtime.send_command("account.deposit", data={"accountId": "1", ...}, id=client_id)

        `id` is the message ID: give the client ID. `mode` overrides the mode of the class."""
        message: Command = self.command_class(command).from_data(data or {}) if isinstance(command, str) else command
        _handler_class, command_class = self._command_entry(message.message_type())
        mode = mode or command_class.mode

        message_data = self._command_data(message, id, metadata or {})
        stream = streams.command_stream(command_class.category or "", message.entity_id())

        try:
            self.message_store.write([message_data], stream)
        except DuplicateMessageIdError:
            return self.result(message_data.id).with_(replayed=True)

        written = self.message_store.message_by_id(message_data.id)
        assert written is not None
        if mode == "async":
            return Result(command_id=written.id, status="pending")

        outcome, attempts = self._handle_through(written)
        final = self.result(written.id).with_(attempts=attempts)
        return final.with_(status="unfinished") if outcome == "unfinished" else final

    def _command_data(self, command: Command, id: str | None, metadata: dict[str, Any]) -> MessageData:
        """The stored form of a command to send, with its message ID and its time."""
        message_data = command.to_message_data()
        if id:
            message_data.id = id
        message_data.metadata.update(metadata)
        message_data.metadata["commandTime"] = format_time(message_data.metadata.get("commandTime") or self.clock())
        return message_data

    def result(self, command_id: str) -> Result:
        """The result of a command, from the message store."""
        command_data = self.message_store.message_by_id(command_id)
        if command_data is None:
            return Result(command_id=command_id, status="not_found")
        caused = self._caused_by(command_data)
        handled = next((message for message in caused if message.type == HANDLED_TYPE), None)
        if handled is None:
            return Result(command_id=command_id, status="pending")
        return Result(
            command_id=command_id,
            status=str(handled.data["status"]),
            reason=handled.data.get("reason"),
            events=[message for message in caused if message.type not in INTERNAL_TYPES],
        )

    def _caused_by(self, command_data: MessageData) -> list[MessageData]:
        """The messages that a command wrote to the stream of its entity."""
        entity_stream = self._entity_stream_of(command_data)
        caused = self.message_store.read_by_causation(command_data.id)
        return [message for message in caused if message.stream_name == entity_stream]

    def consume_command(self, command_data: MessageData) -> str:
        """Handles a command that a consumer read from a command stream. Gives handled, skipped
        (check 2: it was handled before), ignored (not a command of this runtime) or
        unfinished."""
        if command_data.type not in self._commands:
            return "ignored"
        entity, _version, _info = self.store_for(streams.entity_category(command_data.category)).fetch(
            streams.id(command_data.stream_name or "") or ""
        )
        if entity.command_position >= (command_data.position or 0):
            return "skipped"
        outcome, _attempts = self._handle_through(command_data)
        return "handled" if outcome == "done" else "unfinished"

    def present(self, name: str, entity_id: str) -> dict[str, Any]:
        """Runs a presenter on an entity."""
        presenter = self.presenters.get(str(name))
        if presenter is None:
            raise ConfigurationError(f"No presenter is named {name}")
        entity, _version, _info = self.store_for(presenter.category).fetch(entity_id)
        return presenter(entity, self.clock())

    def apply_view(self, view_class: type[View], message_data: MessageData) -> str:
        """Applies one message to a view. Gives applied, or ignored when the view has no method
        for its type."""
        return "applied" if view_class(self)(message_data) else "ignored"

    def run_process(self, process_class: type[Process], message_data: MessageData) -> str:
        """Gives one message to a process. Gives processed, or ignored when the process has no
        method for its type."""
        return "processed" if process_class(self)(message_data) else "ignored"

    def tick(self, clock: type[Clock] | str, now: datetime | None = None) -> dict[str, int]:
        """Runs a clock for the interval that has the time `now`. Gives sent and replayed."""
        clock_class = self.clock_named(clock) if isinstance(clock, str) else clock
        instance = clock_class(self, clock_class.slot(now or self.clock()))
        instance.tick(instance.now)
        return {"sent": len(instance.results), "replayed": sum(1 for result in instance.results if result.replayed)}

    def rebuild_view(self, name: str) -> int:
        """Clears a view and applies each event of its categories again, in order. For an async
        view, the position of its consumer moves to the last message, so the host goes on from
        there. Gives the count of the events that a method took.

        The rebuild runs in one transaction when the message store has transactions. Run it when
        no command is handled: events that a transaction commits during the rebuild can be
        missing from the view."""
        view_class = self.view_named(name)
        if "transaction" in capabilities(self.message_store):
            with cast(Transactional, self.message_store).transaction():
                return self._rebuild(view_class)
        return self._rebuild(view_class)

    def _rebuild(self, view_class: type[View]) -> int:
        view_class.clear()
        applied = 0
        for category in view_class.reads:
            count, last = self._apply_category(view_class, category)
            applied += count
            if not view_class.is_inline():
                Consumer(self.message_store, category, name=view_class.name()).seek(last)
        return applied

    def _apply_category(self, view_class: type[View], category: str) -> tuple[int, int]:
        """Applies each message of a category to a view. Gives the count of the messages that a
        method took, and the global position of the last message (0: no messages)."""
        applied = 0
        last = 0
        while True:
            batch = self.message_store.read_category(category, position=last + 1, batch_size=1000)
            for message in batch:
                if self.apply_view(view_class, message) == "applied":
                    applied += 1
            if batch:
                last = batch[-1].global_position or 0
            if len(batch) < 1000:
                return applied, last

    def view_named(self, name: str) -> type[View]:
        return cast(type[View], self._find_named(self.views, name, "view"))

    def process_named(self, name: str) -> type[Process]:
        return cast(type[Process], self._find_named(self.processes, name, "process"))

    def clock_named(self, name: str) -> type[Clock]:
        return cast(type[Clock], self._find_named(self.clocks, name, "clock"))

    @staticmethod
    def _find_named(items: list[Any], name: str, kind: str) -> Any:
        found = next((item for item in items if item.name() == str(name)), None)
        if found is None:
            raise ConfigurationError(f"No {kind} is named {name}")
        return found

    def _command_entry(self, type_name: str) -> tuple[type[Handler], type[Command]]:
        entry = self._commands.get(type_name)
        if entry is None:
            raise UnknownMessageTypeError(f"No handler handles the command {type_name}")
        return entry

    @staticmethod
    def _entity_stream_of(command_data: MessageData) -> str:
        return streams.build(streams.entity_category(command_data.category), streams.id(command_data.stream_name or "") or "")

    def _handle_through(self, command_data: MessageData) -> tuple[str, int]:
        """Handles the commands of one entity in order, up to and including `command_data`
        (check 2). Gives done or unfinished, and the count of attempts."""
        category = streams.entity_category(command_data.category)
        entity_id = streams.id(command_data.stream_name or "") or ""
        store = self.store_for(category)
        attempts = 0
        conflicts = 0
        while True:
            entity, version, _info = store.fetch(entity_id)
            next_command = self._next_command(command_data, entity.command_position)
            if next_command is None:
                return "done", attempts
            attempts += 1
            try:
                self._handle_one(next_command, entity, version, store, entity_id)
            except ExpectedVersionError:
                conflicts += 1
                if conflicts >= self.max_attempts:
                    return "unfinished", attempts

    def _next_command(self, last: MessageData, handled: int) -> MessageData | None:
        """The command after the position `handled` in the command stream of `last`. None when
        `last` is handled."""
        if handled >= (last.position or 0):
            return None
        batch = self.message_store.read_stream(last.stream_name or "", position=handled + 1, batch_size=1)
        return batch[0] if batch else None

    def _handle_one(
        self, command_data: MessageData, entity: Any, version: int | None, store: EntityStore, entity_id: str
    ) -> None:
        handler_class, command_class = self._command_entry(command_data.type)
        command = command_class.build(command_data)
        outcome = self._reserve(command, command_class, handler_class, entity) or handler_class(command, entity)()
        events, status, reason = outcome

        entity_stream = store.stream_name(entity_id)
        messages = [self._event_data(event, command) for event in events]
        handled_data: dict[str, Any] = {"commandId": command.id, "commandType": command.message_type(), "status": status}
        if reason is not None:
            handled_data["reason"] = reason
        handled = MessageData(type=HANDLED_TYPE, data=handled_data, metadata=follow_metadata(command))

        if self.before_entity_write:
            self.before_entity_write(entity_stream)
        new_version = self._write_events([*messages, handled], entity_stream, version, store.category)
        self._publish(command.id or "", entity_stream, new_version)

    def _write_events(self, messages: list[MessageData], entity_stream: str, version: int | None, category: str) -> int:
        """Writes the events of a command. The inline views of the category apply them in the
        same transaction: when a view fails, no event is written."""
        expected = -1 if version is None else version
        inline = [view for view in self.views if view.is_inline() and category in view.reads]
        if not inline:
            return self.message_store.write(messages, entity_stream, expected_version=expected)
        with cast(Transactional, self.message_store).transaction():
            new_version = self.message_store.write(messages, entity_stream, expected_version=expected)
            stored = self._stored_form(messages, entity_stream, version)
            for view_class in inline:
                for message in stored:
                    self.apply_view(view_class, message)
            return new_version

    def _stored_form(self, messages: list[MessageData], entity_stream: str, version: int | None) -> list[MessageData]:
        """The messages as a read gives them, before the commit. They have no global
        position."""
        time = self.clock()
        start = 0 if version is None else version + 1
        return [
            MessageData(
                id=message.id,
                type=message.type,
                data=json_copy(message.data),
                metadata=json_copy(message.metadata),
                stream_name=entity_stream,
                position=start + index,
                time=time,
            )
            for index, message in enumerate(messages)
        ]

    def _reserve(
        self, command: Command, command_class: type[Command], handler_class: type[Handler], entity: Any
    ) -> tuple[list[Any], str, str | None] | None:
        """Check 3. Gives the rejection when another command holds the business key, or None."""
        reservation = command_class.reserve
        if reservation is None:
            return None
        stream = streams.build(reservation.category, str(getattr(command, reservation.field)))
        marker = MessageData(
            type=RESERVED_TYPE,
            data={"commandId": command.id, "commandType": command.message_type()},
            metadata=follow_metadata(command),
        )
        try:
            self.message_store.write([marker], stream, expected_version=-1)
            return None
        except ExpectedVersionError:
            owner = self.message_store.read_stream(stream, batch_size=1)
            if owner and owner[0].data.get("commandId") == command.id:
                return None
            handler = handler_class(command, entity)
            handler.reject(reservation.rejection, command, reason=reservation.reason)
            return handler.events, "rejected", reservation.reason

    @staticmethod
    def _event_data(event: Any, command: Command) -> MessageData:
        message_data: MessageData = event.to_message_data()
        message_data.metadata = {**follow_metadata(command), **message_data.metadata}
        return message_data

    def _publish(self, command_id: str, entity_stream: str, version: int) -> None:
        try:
            self.publisher.publish(command_topic(command_id), self.result(command_id).as_json())
            self.publisher.publish(entity_topic(entity_stream), {"stream": entity_stream, "version": str(version)})
        except Exception as error:  # noqa: BLE001 - a publish failure must not fail the command
            log.warning("[ledger] publish failed: %s", error)
