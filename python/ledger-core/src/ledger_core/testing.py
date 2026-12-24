"""Helpers for the tests of an app: handlers on their own, given/when/then on a runtime with a
memory store, controls (example data) and substitutes (a fixed clock)."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from .entity import Entity
from .fields import in_utc
from .handler import Handler
from .host import Host
from .ids import uuid5
from .message import Command, Message, format_time
from .message_data import MessageData
from .projection import Projection
from .publisher import MemoryPublisher
from .result import Result
from .runtime import Runtime
from .stores.memory import MemoryStore


@dataclass
class HandlerResult:
    """The result of a handler on its own."""

    events: list[Any]
    status: str
    reason: str | None
    entity: Any

    @property
    def types(self) -> list[str]:
        return [event.message_type() for event in self.events]

    @property
    def accepted(self) -> bool:
        return self.status == "accepted"

    @property
    def rejected(self) -> bool:
        return self.status == "rejected"


def project(projection_class: type[Projection], events: list[Any], entity: Entity | None = None) -> Any:
    """Applies events (messages or their stored form) to a new entity, or to `entity`."""
    entity = entity if entity is not None else projection_class.entity()()
    projection = projection_class()
    for event in events:
        projection(entity, event if isinstance(event, MessageData) else event.to_message_data())
    return entity


def handle(
    handler_class: type[Handler], command: Command, given: list[Any] | None = None, time: datetime | str | None = None
) -> HandlerResult:
    """Given events, when a command: runs the handler of the command on the entity of the
    events. It uses no message store, and the idempotence checks do not run. `time` is the time
    of the command (`Handler.time`)::

        result = handle(AccountHandler, Deposit(account_id="1", deposit_id="d", amount=5),
                        given=[AccountOpened(account_id="1", customer_id="c")])
        assert result.types == ["Deposited"]
    """
    if time is not None:
        command.metadata["commandTime"] = format_time(time)
    entity = project(handler_class.projection, given or [])
    events, status, reason = handler_class(command, entity.copy())()
    return HandlerResult(events=events, status=status, reason=reason, entity=project(handler_class.projection, events, entity))


class FixedClock:
    """A clock substitute: a fixed time that a test moves::

    clock = FixedClock("2026-01-01T00:00:00Z")
    runtime = Runtime(..., clock=clock)
    clock.advance(60)
    """

    def __init__(self, time: datetime | str | None = None) -> None:
        self.now = _time(time) if time is not None else controls.time()

    def __call__(self) -> datetime:
        return self.now

    def advance(self, seconds: float) -> datetime:
        self.now += timedelta(seconds=seconds)
        return self.now

    def set(self, time: datetime | str) -> datetime:
        self.now = _time(time)
        return self.now


def _time(value: datetime | str) -> datetime:
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return in_utc(value)


class controls:  # noqa: N801 - a namespace, as Eventide's controls
    """Example data, the same in each run."""

    @staticmethod
    def id(name: str = "example") -> str:
        """A UUID for a name: the same name gives the same UUID."""
        return uuid5(f"controls/{name}")

    @staticmethod
    def time(offset: float = 0) -> datetime:
        return datetime(2026, 1, 1, tzinfo=UTC) + timedelta(seconds=offset)

    @staticmethod
    def message_data(
        type: str = "Example",
        data: dict[str, Any] | None = None,
        metadata: dict[str, Any] | None = None,
        stream_name: str | None = None,
        position: int = 0,
    ) -> MessageData:
        stream_name = stream_name or f"example-{controls.id()}"
        return MessageData(
            id=controls.id(f"{stream_name}/{position}"),
            type=type,
            data=data or {},
            metadata=metadata or {},
            stream_name=stream_name,
            position=position,
            time=controls.time(),
        )


class Harness:
    """Given/when/then on a runtime with a memory store and a fixed clock::

    harness = Harness(handlers=[AccountHandler], views=[Balances])
    harness.given("account-1", AccountOpened(account_id="1", customer_id="c"))
    result = harness.when(Deposit(account_id="1", deposit_id="d", amount=5))
    harness.settle()
    assert harness.types("account-1") == ["AccountOpened", "Deposited", "ledger.handled"]
    """

    def __init__(self, handlers: list[type[Handler]], clock: FixedClock | None = None, **options: Any) -> None:
        self.handlers = handlers
        self.clock = clock or FixedClock()
        self.message_store = MemoryStore()
        self.publisher = MemoryPublisher()
        self.runtime = Runtime(self.message_store, handlers=handlers, clock=self.clock, publisher=self.publisher, **options)
        self.host = Host(self.runtime)

    def given(self, stream_name: str, *events: Message | MessageData) -> Harness:
        """Writes events to a stream, with no handler."""
        self.message_store.write(
            [event if isinstance(event, MessageData) else event.to_message_data() for event in events], stream_name
        )
        return self

    def when(self, command: Command, **options: Any) -> Result:
        """Sends a command. Gives its result."""
        return self.runtime.send_command(command, **options)

    def settle(self, rounds: int = 50) -> Counter[str]:
        """Runs the consumers of the host until a run reads no message. Gives the counts of the
        outcomes."""
        totals: Counter[str] = Counter()
        for _round in range(rounds):
            counts = self.host.consume()
            if sum(counts.values()) == 0:
                break
            totals.update(counts)
        return totals

    def messages(self, stream_name: str) -> list[MessageData]:
        return self.message_store.read_stream(stream_name)

    def types(self, stream_name: str) -> list[str]:
        return [message.type for message in self.messages(stream_name)]

    def entity(self, category: str, entity_id: str) -> Any:
        """The entity of a category and an ID, read with no cache."""
        entity, _version, _info = self.runtime.store_for(category).fetch(entity_id, use_cache=False)
        return entity
