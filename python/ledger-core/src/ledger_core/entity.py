"""Entities: the state of one stream."""

from __future__ import annotations

import copy
from typing import Any, ClassVar

from .fields import Model


class Entity(Model):
    """The state of one stream. A projection builds it, and the store saves it as a snapshot. It
    has the role that DDD calls an aggregate::

        class Account(Entity):
            schema_version = 1
            snapshot_every = 100
            balance = field.integer(default=0)

            def has_funds(self, amount: int) -> bool:
                return self.balance >= amount

    The methods of an entity take the time as an argument. An entity does not read the clock.
    """

    schema_version: ClassVar[int] = 1
    #: Write a snapshot after this count of events. None: no snapshots.
    snapshot_every: ClassVar[int | None] = None

    #: The position of the last command of this entity that a handler handled, in the command
    #: stream of the entity (idempotence check 2). It is -1 before the first command.
    command_position: int

    def _assign_defaults(self) -> None:
        super()._assign_defaults()
        self.command_position = -1

    def copy(self) -> Any:
        """A deep copy, through the stored form. The stored form has the value of a json field
        itself, so it is copied too."""
        other = type(self).from_data(copy.deepcopy(self.to_data()))
        other.command_position = self.command_position
        return other
