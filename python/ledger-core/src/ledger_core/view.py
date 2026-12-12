"""Views: tables of the app that events change."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, ClassVar

from .casing import camelize
from .errors import ConfigurationError
from .message import Event
from .message_data import MessageData

if TYPE_CHECKING:
    from .runtime import Runtime

MODES = ("inline", "async")


class View:
    """A view: a table of the app that events change. One method for each event type, marked
    with `@apply`::

        class AccountBalances(View):
            view_name = "account_balances"
            reads = ("account",)
            mode = "inline"

            @apply(Deposited)
            def deposited(self, deposited: Deposited) -> None:
                row = Balance.objects.get(account_id=deposited.account_id)
                if row.version >= deposited.position:
                    return
                row.balance += deposited.amount
                row.version = deposited.position
                row.save()

            @classmethod
            def clear(cls) -> None:
                Balance.objects.all().delete()

    An inline view writes in the transaction of the events. An async view (the default) writes
    in a consumer of the host, named after the view.

    A view can get an event two times: after a restart of its consumer, or after a rewind. Keep
    the position of the last event of each stream in the row, and ignore an event at or before
    it.
    """

    view_name: ClassVar[str] = ""
    reads: ClassVar[tuple[str, ...]] = ()
    mode: ClassVar[str] = "async"
    appliers: ClassVar[dict[str, tuple[type[Event], str]]] = {}

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        if "reads" in vars(cls):
            cls.reads = tuple(camelize(category) for category in cls.reads)
        if cls.mode not in MODES:
            raise ConfigurationError(f"The mode of {cls.__name__} is inline or async")
        appliers = dict(getattr(cls, "appliers", {}))
        for name, value in vars(cls).items():
            event_class = getattr(value, "__ledger_applies__", None)
            if event_class is not None:
                appliers[event_class.message_type()] = (event_class, name)
        cls.appliers = appliers

    @classmethod
    def name(cls) -> str:
        if not cls.view_name:
            raise ConfigurationError(f"{cls.__name__} has no view_name")
        return cls.view_name

    @classmethod
    def is_inline(cls) -> bool:
        return cls.mode == "inline"

    @classmethod
    def clear(cls) -> None:
        """Removes each row. A rebuild calls it first."""
        raise ConfigurationError(f"{cls.__name__} has no clear method, so it cannot be rebuilt")

    def __init__(self, runtime: Runtime) -> None:
        self.runtime = runtime

    def __call__(self, message_data: MessageData) -> bool:
        """Applies one message of the stored form. Gives True when a method ran."""
        found = self.appliers.get(message_data.type)
        if found is None:
            return False
        event_class, name = found
        getattr(self, name)(event_class.build(message_data))
        return True
