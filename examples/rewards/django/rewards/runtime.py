"""The expiry clock, the presenter and the runtime of the rewards registry."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

import yaml
from ledger_core import Clock, MessageStore, Presenter, Runtime

from .domain import AccountHandler, Expire, Lot, PointsAccount, TransferHandler, TransferProcess, time
from .views import BalancesView, ExpiringLotsView, LiabilityView, StatementView

VIEWS = [BalancesView, StatementView, ExpiringLotsView, LiabilityView]

#: The scenarios of the demo, next to this package or in the repository.
SCENARIOS = next(
    (path for path in (parent / "scenarios" for parent in Path(__file__).resolve().parents) if path.is_dir()),
    Path("scenarios"),
)


class ExpiryClock(Clock):
    """Each 5 minutes: sends points.expire to each account with a lot that has expired or a hold
    that has ended. The handler decides, so a late run or a second run changes nothing."""

    clock_name = "rewards_expiry"
    every = 300

    def tick(self, now: datetime) -> None:
        for account_id in ExpiringLotsView.due(time(now)):
            self.send_command(Expire(account_id=account_id))


def _points(lots: list[Lot]) -> int:
    return sum(lot.remaining for lot in lots)


def _present(account: PointsAccount, at: datetime) -> dict[str, Any]:
    now = time(at)
    live = sorted((lot for lot in account.lots if lot.is_live(now)), key=Lot.debit_key)
    available = [lot for lot in live if lot.is_spendable(now)]
    return {
        "status": account.status,
        "balance": account.balance,
        "available": _points(available),
        "pending": _points(live) - _points(available),
        "reserved": account.reserved,
        "debt": account.debt,
        "lots": [
            {"lotId": lot.lot_id, "points": lot.remaining, "availableTime": lot.available_time, "expiryTime": lot.expiry_time}
            for lot in live
        ],
    }


def presenter(allowed: Callable[[Any, str], bool] | None = None) -> Presenter:
    """What the wallet shows: the points at the time `at`, and the lots that expire first."""
    fields = {
        "status": "string",
        "balance": "integer",
        "available": "integer",
        "pending": "integer",
        "reserved": "integer",
        "debt": "integer",
        "lots": "json",
    }
    return Presenter("points_account", category="pointsAccount", fields=fields, present=_present, allowed=allowed)


def runtime(message_store: MessageStore, allowed: Callable[[Any, str], bool] | None = None, **options: Any) -> Runtime:
    """A runtime of the rewards registry, with empty views."""
    for view in VIEWS:
        view.clear()
    return Runtime(
        message_store,
        handlers=[AccountHandler, TransferHandler],
        presenters=[presenter(allowed)],
        views=VIEWS,
        processes=[TransferProcess],
        clocks=[ExpiryClock],
        **options,
    )


def scenarios() -> list[dict[str, Any]]:
    """The scenarios of the demo (../../scenarios)."""
    cases: list[dict[str, Any]] = []
    for path in sorted(SCENARIOS.glob("*.yaml")):
        cases.extend(yaml.safe_load(path.read_text("utf-8"))["cases"])
    return cases
