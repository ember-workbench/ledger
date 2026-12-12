"""The time of the demo: the system clock and an offset that POST /rewards/clock moves."""

from __future__ import annotations

import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

_lock = threading.Lock()
_offset = timedelta()
_base: Callable[[], datetime] = lambda: datetime.now(UTC)  # noqa: E731


def now() -> datetime:
    with _lock:
        return _base() + _offset


def advance(days: int) -> None:
    global _offset
    with _lock:
        _offset += timedelta(days=days)


def reset(base: Callable[[], datetime] | None = None) -> None:
    """Sets the real clock (the tests give a fixed time) and removes the offset."""
    global _base, _offset
    with _lock:
        _base = base or (lambda: datetime.now(UTC))
        _offset = timedelta()
