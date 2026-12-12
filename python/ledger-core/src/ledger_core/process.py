"""Processes: handlers of events that send commands."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, ClassVar

from . import stream_name as streams
from .casing import camelize
from .errors import ConfigurationError
from .ids import uuid5
from .message import Command, Event, follow_metadata
from .message_data import MessageData
from .result import Result

if TYPE_CHECKING:
    from .runtime import Runtime


def on(event_class: type[Event]) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Marks a method of a process as the handler of an event class."""

    def mark(method: Callable[..., Any]) -> Callable[..., Any]:
        method.__ledger_on__ = event_class  # type: ignore[attr-defined]
        return method

    return mark


@dataclass(frozen=True)
class Source:
    """A category that a process reads. `correlation` reads only the events with a
    `correlationStreamName` of that category."""

    category: str
    correlation: str | None = None


class Process:
    """A process: a handler of events that sends commands. Its state is an entity with its own
    stream, for example `transfer-<id>`, that its own commands change::

        class TransferProcess(Process):
            process_name = "transfer"
            reads = [Source("transfer"), Source("account", correlation="transfer")]

            @on(TransferStarted)
            def started(self, started: TransferStarted) -> None:
                self.send_command(Withdraw(account_id=started.source_id,
                                           withdrawal_id=started.transfer_id, amount=started.amount))

    The host runs a consumer for each category that the process reads, named after the
    process.

    Each command gets a deterministic ID from the process name, the event ID and a key: by
    default the index of the command in the method. When the process gets an event again, it
    sends the same IDs, and the runtime replays the first results. The commands carry the
    causation of the event and a correlation stream: by default the correlation of the event,
    or the stream of the event.
    """

    process_name: ClassVar[str] = ""
    reads: ClassVar[list[Source]] = []
    handlers: ClassVar[dict[str, tuple[type[Event], str]]] = {}

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        if "reads" in vars(cls):
            cls.reads = [
                Source(camelize(source.category), camelize(source.correlation) if source.correlation else None)
                for source in cls.reads
            ]
        handlers = dict(getattr(cls, "handlers", {}))
        for name, value in vars(cls).items():
            event_class = getattr(value, "__ledger_on__", None)
            if event_class is not None:
                handlers[event_class.message_type()] = (event_class, name)
        cls.handlers = handlers

    @classmethod
    def name(cls) -> str:
        if not cls.process_name:
            raise ConfigurationError(f"{cls.__name__} has no process_name")
        return cls.process_name

    def __init__(self, runtime: Runtime) -> None:
        self.runtime = runtime
        self.event: Any = None
        self._index = 0

    def __call__(self, message_data: MessageData) -> bool:
        """Runs the method of the event type. Gives True when a method ran."""
        found = self.handlers.get(message_data.type)
        if found is None:
            return False
        event_class, name = found
        self.event = event_class.build(message_data)
        self._index = 0
        getattr(self, name)(self.event)
        return True

    def send_command(
        self, command: Command, *, correlation: str | None = None, key: str | int | None = None, mode: str | None = None
    ) -> Result:
        """Sends a command with a deterministic ID. Gives its result."""
        key = self._index if key is None else key
        self._index += 1
        message_id = uuid5(f"process/{self.name()}/{self.event.id}/{key}")
        metadata = {**follow_metadata(self.event), **command.metadata}
        metadata["correlationStreamName"] = correlation or self.correlation_stream
        return self.runtime.send_command(command, id=message_id, mode=mode, metadata=metadata)

    @property
    def correlation_stream(self) -> str:
        """The correlation stream of the event, or the stream of the event."""
        return str(self.event.metadata.get("correlationStreamName") or self.event.stream_name)

    @property
    def correlation_id(self) -> str:
        """The ID of the correlation stream: for example the transfer ID."""
        return streams.id(self.correlation_stream) or ""

    def fetch(self, category: str, entity_id: str) -> Any:
        """Reads an entity."""
        entity, _version, _info = self.runtime.store_for(category).fetch(entity_id)
        return entity
