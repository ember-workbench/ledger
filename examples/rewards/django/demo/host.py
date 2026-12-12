"""The host of the demo, in a thread of the web process. One thread at a time runs it: the host
thread or a request."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from typing import TypeVar

import ledger_django
from django.db import close_old_connections
from ledger_core import Host

from rewards import VIEWS

from . import clock

T = TypeVar("T")
_lock = threading.Lock()
_host: Host | None = None
log = logging.getLogger(__name__)


def _with_host(fn: Callable[[Host], T]) -> T:
    global _host
    with _lock:
        if _host is None or _host.runtime is not ledger_django.runtime():
            _host = Host(ledger_django.runtime())
        return fn(_host)


def settle() -> None:
    """Runs the consumers until a run reads no message."""

    def run(host: Host) -> None:
        for _ in range(50):
            if sum(host.consume().values()) == 0:
                return

    _with_host(run)


def advance(days: int) -> int:
    """Moves the time of the demo and runs the clocks at the new time. Gives the count of the
    commands that the clocks sent."""
    clock.advance(days)
    sent = _with_host(lambda host: host.tick())
    settle()
    return sent


def rebuild_views() -> None:
    """Rebuilds the views from the store: their rows are in memory."""
    runtime = ledger_django.runtime()
    for view in VIEWS:
        view.clear()
        runtime.rebuild_view(view.view_name)


def reset() -> None:
    global _host
    with _lock:
        _host = None


def start(interval: float = 0.2) -> threading.Thread:
    def loop() -> None:
        while True:
            try:
                counts = _with_host(lambda host: host.run_once())
            except Exception:  # noqa: BLE001
                log.exception("The host run failed")
                counts = {}
            finally:
                close_old_connections()
            if sum(counts.values()) == 0:
                time.sleep(interval)

    thread = threading.Thread(target=loop, name="ledger-host", daemon=True)
    thread.start()
    return thread
