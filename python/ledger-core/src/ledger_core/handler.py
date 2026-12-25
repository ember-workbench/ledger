"""Handlers: they decide on commands."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, ClassVar

from .casing import camelize
from .entity import Entity
from .errors import ConfigurationError
from .fields import in_utc
from .message import Command, Event, parse_time
from .projection import Projection


def handle(command_class: type[Command]) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Marks a method of a handler as the handler of a command class."""

    def mark(method: Callable[..., Any]) -> Callable[..., Any]:
        method.__ledger_handles__ = command_class  # type: ignore[attr-defined]
        return method

    return mark


class Handler:
    """Handles commands. One method for each command type. A method reads the entity and adds
    events with `write`, or rejects the command with `reject`. The runtime writes the events
    after the method, with the expected version of the entity stream::

        class AccountHandler(Handler):
            category = "account"
            projection = AccountProjection

            @handle(Withdraw)
            def withdraw(self, command: Withdraw, account: Account) -> None:
                if not account.has_funds(command.amount):
                    return self.reject(WithdrawalRejected, command, reason="insufficient_funds")
                self.write(Withdrawn.follow(command))
    """

    category: ClassVar[str]
    projection: ClassVar[type[Projection]]
    handlers: ClassVar[dict[str, tuple[type[Command], str]]] = {}

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        if "category" in vars(cls):
            cls.category = camelize(cls.category)
        handlers = dict(getattr(cls, "handlers", {}))
        for name, value in vars(cls).items():
            command_class = getattr(value, "__ledger_handles__", None)
            if command_class is not None:
                if not command_class.category:
                    command_class.category = cls.category
                handlers[command_class.message_type()] = (command_class, name)
        cls.handlers = handlers

    @classmethod
    def command_classes(cls) -> list[type[Command]]:
        return [command_class for command_class, _ in cls.handlers.values()]

    @classmethod
    def category_name(cls) -> str:
        if not getattr(cls, "category", None):
            raise ConfigurationError(f"{cls.__name__} has no category")
        return cls.category

    def __init__(self, command: Command, entity: Entity) -> None:
        self.command = command
        self.entity = entity
        self.events: list[Event] = []
        self.rejection: str | None = None

    @property
    def time(self) -> datetime:
        """The time of the command: its `commandTime` metadata, else the time the store wrote
        it, else now. Decide with this time, not with the wall clock."""
        value = self.command.metadata.get("commandTime")
        if value:
            return parse_time(value)
        if isinstance(self.command.time, datetime):
            return in_utc(self.command.time)
        return datetime.now(UTC)

    def __call__(self) -> tuple[list[Event], str, str | None]:
        """Runs the method of the command. Gives the events, the status and the reason."""
        _command_class, name = self.handlers[self.command.message_type()]
        getattr(self, name)(self.command, self.entity)
        return self.events, ("accepted" if self.rejection is None else "rejected"), self.rejection

    def write(self, event: Event) -> Event:
        """Adds an event to the result."""
        self.events.append(event)
        return event

    def reject(self, event_class: type[Event], command: Command, *, reason: str, **values: Any) -> Event:
        """Adds a rejection event that follows the command, with a reason."""
        self.rejection = str(reason)
        return self.write(event_class.follow(command, reason=str(reason), **values))
