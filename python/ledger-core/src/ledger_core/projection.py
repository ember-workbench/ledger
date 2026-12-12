"""Projections: they apply events to an entity."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, ClassVar

from .entity import Entity
from .errors import ConfigurationError
from .message import Event
from .message_data import MessageData


def apply(event_class: type[Event]) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Marks a method of a projection as the applier of an event class."""

    def mark(method: Callable[..., Any]) -> Callable[..., Any]:
        method.__ledger_applies__ = event_class  # type: ignore[attr-defined]
        return method

    return mark


class Projection:
    """Applies events to an entity. One method for each event type::

        class AccountProjection(Projection):
            entity_class = Account

            @apply(Deposited)
            def deposited(self, account: Account, deposited: Deposited) -> None:
                account.balance += deposited.amount

    An event of a type with no method does not change the entity.
    """

    entity_class: ClassVar[type[Entity]]
    appliers: ClassVar[dict[str, tuple[type[Event], str]]] = {}

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        appliers = dict(getattr(cls, "appliers", {}))
        for name, value in vars(cls).items():
            event_class = getattr(value, "__ledger_applies__", None)
            if event_class is not None:
                appliers[event_class.message_type()] = (event_class, name)
        cls.appliers = appliers

    @classmethod
    def entity(cls) -> type[Entity]:
        entity_class: type[Entity] | None = getattr(cls, "entity_class", None)
        if entity_class is None:
            raise ConfigurationError(f"{cls.__name__} has no entity_class")
        return entity_class

    @classmethod
    def event_classes(cls) -> list[type[Event]]:
        return [event_class for event_class, _ in cls.appliers.values()]

    def __call__(self, entity: Entity, message_data: MessageData) -> bool:
        """Applies one message of the stored form. Gives True when a method ran."""
        found = self.appliers.get(message_data.type)
        if found is None:
            return False
        event_class, name = found
        getattr(self, name)(entity, event_class.build(message_data))
        return True
