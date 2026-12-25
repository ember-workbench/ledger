"""The `LEDGER` setting of the host.

```python
LEDGER = {
    "HANDLERS": ["points.ledger.AccountHandler"],   # the handler classes
    "PRESENTERS": ["points.ledger.ACCOUNT"],         # the presenters
    "VIEWS": ["points.views.Balances"],              # the view classes
    "PROCESSES": [],                                # the process classes
    "CLOCKS": [],                                   # the clock classes
    "DATABASE": "default",                          # the database alias of the SQL table
    "STORE": None,             # a message store, or a function that makes it. Default: DjangoStore
    "PUBLISHER": None,         # publishes the topics, after the commit. Default: none
    "CURRENT_USER": None,      # current_user(request). Default: request.user, if authenticated
    "USER_ID": None,           # user_id(user) -> str. Default: the ACTOR of Scribe
    "MAX_ATTEMPTS": 3,         # the attempts of a handler after version conflicts
    "POLL_INTERVAL": 0.1,      # the host waits this many seconds after a read with no messages
    "INSPECT_ALLOWED": None,   # inspect_allowed(user) -> bool, for the inspect routes. Default: no user
    "CLOCK": None,             # clock() -> datetime, the time of the runtime. Default: now, in UTC
}
```

A value can be the object, or the dotted path of the object.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from django.conf import settings
from django.http import HttpRequest
from django.utils.module_loading import import_string

from ledger_core import Clock, Handler, MessageStore, NullPublisher, Presenter, Process, Publisher, View


def _load(value: Any) -> Any:
    return import_string(value) if isinstance(value, str) else value


def default_current_user(request: HttpRequest) -> Any:
    user = getattr(request, "user", None)
    if user is None or getattr(user, "is_authenticated", True) is False:
        return None
    return user


def default_user_id(user: Any) -> str | None:
    if user is None or getattr(user, "is_authenticated", True) is False:
        return None
    from scribe_django.conf import config

    actor = str(config().actor(user))
    # The default actor of Scribe gives the text "None" for a user with no key.
    return None if actor == "None" and getattr(user, "pk", user) is None else actor


@dataclass
class Settings:
    handlers: list[type[Handler]]
    presenters: list[Presenter]
    views: list[type[View]]
    processes: list[type[Process]]
    clocks: list[type[Clock]]
    database: str
    store: Callable[[], MessageStore]
    publisher: Publisher
    current_user: Callable[[HttpRequest], Any]
    user_id: Callable[[Any], str | None]
    max_attempts: int
    poll_interval: float
    inspect_allowed: Callable[[Any], bool]
    clock: Callable[[], datetime] | None = None


def _load_all(values: list[Any]) -> list[Any]:
    return [_load(value) for value in values]


def _store_factory(store: Any, database: str) -> Callable[[], MessageStore]:
    """The function that makes the store, from the loaded STORE option: a function, a store, or
    None for the SQL table store."""
    if store is None:

        def table_store() -> MessageStore:
            from .store import DjangoStore

            return DjangoStore(using=database)

        return table_store
    if callable(store):
        return store  # type: ignore[no-any-return]
    return lambda: store


def ledger_settings() -> Settings:
    options: dict[str, Any] = getattr(settings, "LEDGER", {})
    database = options.get("DATABASE", "default")
    return Settings(
        store=_store_factory(_load(options.get("STORE")), database),
        handlers=_load_all(options.get("HANDLERS", [])),
        presenters=_load_all(options.get("PRESENTERS", [])),
        views=_load_all(options.get("VIEWS", [])),
        processes=_load_all(options.get("PROCESSES", [])),
        clocks=_load_all(options.get("CLOCKS", [])),
        database=database,
        publisher=_load(options.get("PUBLISHER")) or NullPublisher(),
        current_user=_load(options.get("CURRENT_USER")) or default_current_user,
        user_id=_load(options.get("USER_ID")) or default_user_id,
        max_attempts=int(options.get("MAX_ATTEMPTS", 3)),
        poll_interval=float(options.get("POLL_INTERVAL", 0.1)),
        inspect_allowed=_load(options.get("INSPECT_ALLOWED")) or _nobody,
        clock=_load(options.get("CLOCK")),
    )


def _nobody(user: Any) -> bool:
    return False
