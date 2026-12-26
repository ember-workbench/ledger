"""Clocks: processes that the host runs one time in each interval."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING, ClassVar

from .errors import ConfigurationError
from .fields import in_utc
from .ids import uuid5
from .message import Command, format_time
from .result import Result

if TYPE_CHECKING:
    from .runtime import Runtime


class Clock:
    """A process on a clock. The host calls `tick` one time in each interval::

        class ExpiryClock(Clock):
            clock_name = "expiry"
            every = 300

            def tick(self, now: datetime) -> None:
                for account_id in expiring_accounts(now):
                    self.send_command(Expire(account_id=account_id))

    The intervals start at the Unix epoch. `now` is the start of the interval, and each command
    gets a deterministic ID from the clock name, the interval and a key. The default key is the
    command type and the entity ID. So a late run or a second run in the same interval sends
    the same IDs, and the runtime replays them.
    """

    clock_name: ClassVar[str] = ""
    every: ClassVar[int] = 0

    @classmethod
    def name(cls) -> str:
        if not cls.clock_name:
            raise ConfigurationError(f"{cls.__name__} has no clock_name")
        return cls.clock_name

    @classmethod
    def slot(cls, time: datetime) -> datetime:
        """The start of the interval that has the time."""
        if cls.every <= 0:
            raise ConfigurationError(f"{cls.__name__} has no interval. Set `every` to a count of seconds.")
        seconds = int(in_utc(time).timestamp())
        return datetime.fromtimestamp(seconds - seconds % cls.every, UTC)

    def __init__(self, runtime: Runtime, now: datetime) -> None:
        self.runtime = runtime
        self.now = now
        self.results: list[Result] = []

    def tick(self, now: datetime) -> None:
        raise ConfigurationError(f"{type(self).__name__} has no tick method")

    def send_command(self, command: Command, *, key: str | None = None, mode: str | None = None) -> Result:
        """Sends a command with a deterministic ID. Gives its result."""
        key = key or f"{command.message_type()}/{command.entity_id()}"
        message_id = uuid5(f"clock/{self.name()}/{int(self.now.timestamp())}/{key}")
        result = self.runtime.send_command(command, id=message_id, mode=mode, metadata={"commandTime": format_time(self.now)})
        self.results.append(result)
        return result
