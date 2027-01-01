"""The views of the rewards registry. The rows are in memory: the demo rebuilds the views at start."""

from __future__ import annotations

import copy
import threading
from collections.abc import Callable
from typing import Any

from ledger_core import Event, View

from .domain import (
    AccountClosed,
    AccountOpened,
    AccountReinstated,
    AccountSuspended,
    Allocation,
    EarnReversed,
    ExpiryExtended,
    HoldEnded,
    PointsAdjusted,
    PointsEarned,
    PointsExpired,
    PointsForfeited,
    PointsRedeemed,
    PointsReserved,
    RedemptionRefunded,
    ReservationReleased,
    TransferReceived,
    TransferReturned,
    TransferSent,
    allocation,
    program_of,
)


class Rows:
    def __init__(self) -> None:
        self._rows: dict[str, dict[str, Any]] = {}
        self._lock = threading.Lock()

    def clear(self) -> None:
        with self._lock:
            self._rows.clear()

    def get(self, key: str) -> dict[str, Any] | None:
        with self._lock:
            return copy.deepcopy(self._rows.get(key))

    def all(self) -> dict[str, dict[str, Any]]:
        with self._lock:
            return copy.deepcopy(self._rows)

    def change(self, key: str, event: Any, start: dict[str, Any], change: Callable[[dict[str, Any]], None]) -> None:
        """Changes the row of `key` with the event, unless the row has the event already."""
        with self._lock:
            row = self._rows.setdefault(key, {**copy.deepcopy(start), "version": -1})
            if row["version"] >= event.position:
                return
            change(row)
            row["version"] = event.position

    def update(self, key: str, start: dict[str, Any], change: Callable[[dict[str, Any]], None]) -> None:
        """Changes the row of `key`, with no check of the position."""
        with self._lock:
            change(self._rows.setdefault(key, copy.deepcopy(start)))


def _reversed_changes(event: EarnReversed) -> tuple[int, int, int]:
    return -(event.points + event.held_points()), -event.held_points(), event.debt


def _paid_changes(event: Any) -> tuple[int, int, int]:
    return event.points - event.debt_paid, 0, -event.debt_paid


#: How an event of each type changes the balance, the reserved points and the debt of an account.
CHANGES: dict[type[Event], Callable[[Any], tuple[int, int, int]]] = {
    PointsEarned: _paid_changes,
    RedemptionRefunded: _paid_changes,
    PointsRedeemed: lambda event: (-event.points, -event.points if event.hold_id else 0, 0),
    PointsReserved: lambda event: (0, event.points, 0),
    ReservationReleased: lambda event: (0, -event.points, 0),
    HoldEnded: lambda event: (0, -event.points, 0),
    EarnReversed: _reversed_changes,
    PointsAdjusted: lambda event: (event.points, 0, 0),
    TransferReceived: lambda event: (event.points, 0, 0),
    TransferReturned: lambda event: (event.points, 0, 0),
    PointsExpired: lambda event: (-event.points, 0, 0),
    PointsForfeited: lambda event: (-event.points, 0, 0),
    TransferSent: lambda event: (-event.points, 0, 0),
}


def changes(event: Any) -> tuple[int, int, int]:
    """How an event changes the balance, the reserved points and the debt of an account."""
    change = CHANGES.get(type(event))
    return change(event) if change else (0, 0, 0)


#: The statement kind of an event, and the field of its reference.
KINDS: dict[type[Event], tuple[str, str | None]] = {
    PointsEarned: ("earned", "reference"),
    PointsRedeemed: ("redeemed", "redemption_id"),
    PointsReserved: ("reserved", "hold_id"),
    ReservationReleased: ("released", "hold_id"),
    HoldEnded: ("hold_ended", "hold_id"),
    EarnReversed: ("reversed", "reference"),
    RedemptionRefunded: ("refunded", "redemption_id"),
    PointsAdjusted: ("adjusted", "adjustment_id"),
    PointsExpired: ("expired", "lot_id"),
    PointsForfeited: ("forfeited", None),
    TransferSent: ("transfer_sent", "transfer_id"),
    TransferReceived: ("transfer_received", "transfer_id"),
    TransferReturned: ("transfer_returned", "transfer_id"),
}


def command_time(event: Any) -> str:
    return str(event.metadata.get("commandTime") or "")


def _applies(view_class: type[View], event_classes: list[type[Event]], method: str) -> None:
    """Gives one method of a view the events of each class."""
    view_class.appliers = {**view_class.appliers, **{cls.message_type(): (cls, method) for cls in event_classes}}


class BalancesView(View):
    """One row for each account: status, balance, reserved, debt."""

    view_name = "rewards_balances"
    reads = ("pointsAccount",)
    mode = "inline"

    ROWS = Rows()
    START: dict[str, Any] = {"status": None, "program": None, "balance": 0, "reserved": 0, "debt": 0}
    STATUSES: dict[type[Event], str] = {AccountSuspended: "suspended", AccountReinstated: "open", AccountClosed: "closed"}

    @classmethod
    def clear(cls) -> None:
        cls.ROWS.clear()

    @classmethod
    def read(cls, account_id: str) -> dict[str, Any]:
        row = cls.ROWS.get(account_id)
        return {**row, "exists": True} if row else {"exists": False}

    @classmethod
    def all(cls) -> list[dict[str, Any]]:
        return [{**row, "accountId": key} for key, row in sorted(cls.ROWS.all().items())]

    def opened(self, opened: AccountOpened) -> None:
        def change(row: dict[str, Any]) -> None:
            row["status"] = "open"
            row["program"] = opened.program

        self.ROWS.change(opened.account_id, opened, self.START, change)

    def status_changed(self, event: Any) -> None:
        self.ROWS.change(event.account_id, event, self.START, lambda row: row.update(status=self.STATUSES[type(event)]))

    def changed(self, event: Any) -> None:
        def change(row: dict[str, Any]) -> None:
            balance, reserved, debt = changes(event)
            row["balance"] += balance
            row["reserved"] = 0 if isinstance(event, PointsForfeited) else row["reserved"] + reserved
            row["debt"] += debt

        self.ROWS.change(event.account_id, event, self.START, change)


_applies(BalancesView, [AccountOpened], "opened")
_applies(BalancesView, list(BalancesView.STATUSES), "status_changed")
_applies(BalancesView, list(KINDS), "changed")


class StatementView(View):
    """One row for each event that changes the balance or the holds of an account."""

    view_name = "rewards_statement"
    reads = ("pointsAccount",)

    ROWS = Rows()
    START: dict[str, Any] = {"balance": 0, "rows": []}

    @classmethod
    def clear(cls) -> None:
        cls.ROWS.clear()

    @classmethod
    def read(cls, account_id: str) -> dict[str, Any]:
        row = cls.ROWS.get(account_id)
        return {"exists": True, "rows": row["rows"]} if row else {"exists": False}

    def changed(self, event: Any) -> None:
        kind, reference = KINDS[type(event)]

        def change(row: dict[str, Any]) -> None:
            points = changes(event)[0]
            row["balance"] += points
            row["rows"].append(
                {
                    "position": event.position,
                    "time": command_time(event),
                    "kind": kind,
                    "points": points,
                    "reference": getattr(event, reference) if reference else None,
                    "balance": row["balance"],
                }
            )

        self.ROWS.change(event.account_id, event, self.START, change)


_applies(StatementView, list(KINDS), "changed")


def _add(row: dict[str, Any], allocations: list[Allocation]) -> None:
    for item in allocations:
        lot = row["lots"].setdefault(item.lot_id, {"points": 0, "expiryTime": item.expiry_time})
        lot["points"] += item.points
        if lot["points"] <= 0:
            del row["lots"][item.lot_id]


def _take(row: dict[str, Any], allocations: list[Allocation]) -> None:
    _add(row, [allocation(item.lot_id, -item.points) for item in allocations])


def _lot_earned(row: dict[str, Any], event: PointsEarned) -> None:
    _add(row, [allocation(event.reference, event.points - event.debt_paid, event.expiry_time)])


def _lots_redeemed(row: dict[str, Any], event: PointsRedeemed) -> None:
    if event.hold_id:
        row["holds"].pop(event.hold_id, None)
    else:
        _take(row, event.allocations)


def _lots_reserved(row: dict[str, Any], event: PointsReserved) -> None:
    _take(row, event.allocations)
    row["holds"][event.hold_id] = {"points": event.points, "endTime": event.end_time}


def _hold_returned(row: dict[str, Any], event: ReservationReleased | HoldEnded) -> None:
    row["holds"].pop(event.hold_id, None)
    _add(row, event.allocations)


def _lot_reversed(row: dict[str, Any], event: EarnReversed) -> None:
    row["lots"].pop(event.reference, None)
    for held in event.held:
        if held.hold_id in row["holds"]:
            row["holds"][held.hold_id]["points"] -= held.points


def _lots_adjusted(row: dict[str, Any], event: PointsAdjusted) -> None:
    if event.points > 0:
        _add(row, [allocation(event.adjustment_id, event.points, event.expiry_time)])
    else:
        _take(row, event.allocations)


def _expiry_extended(row: dict[str, Any], event: ExpiryExtended) -> None:
    if event.lot_id in row["lots"]:
        row["lots"][event.lot_id]["expiryTime"] = event.expiry_time


def _all_forfeited(row: dict[str, Any], _event: PointsForfeited) -> None:
    row["lots"].clear()
    row["holds"].clear()


#: How an event of each type changes the lots and the holds of an account.
LOT_CHANGES: dict[type[Event], Callable[[dict[str, Any], Any], None]] = {
    PointsEarned: _lot_earned,
    PointsRedeemed: _lots_redeemed,
    PointsReserved: _lots_reserved,
    ReservationReleased: _hold_returned,
    HoldEnded: _hold_returned,
    EarnReversed: _lot_reversed,
    RedemptionRefunded: lambda row, event: _add(row, [*event.allocations, *event.new_lots]),
    PointsAdjusted: _lots_adjusted,
    PointsExpired: lambda row, event: _take(row, [allocation(event.lot_id, event.points)]),
    ExpiryExtended: _expiry_extended,
    PointsForfeited: _all_forfeited,
    TransferSent: lambda row, event: _take(row, event.allocations),
    TransferReceived: lambda row, event: _add(row, event.lots),
    TransferReturned: lambda row, event: _add(row, event.lots),
}


class ExpiringLotsView(View):
    """One row for each lot with points left, and one for each hold. The expiry clock reads it."""

    view_name = "rewards_expiring_lots"
    reads = ("pointsAccount",)
    mode = "inline"

    ROWS = Rows()
    START: dict[str, Any] = {"lots": {}, "holds": {}}

    @classmethod
    def clear(cls) -> None:
        cls.ROWS.clear()

    @classmethod
    def read(cls, account_id: str) -> dict[str, Any]:
        row = cls.ROWS.get(account_id)
        if row is None:
            return {"exists": False}
        lots = [{"lotId": key, **lot} for key, lot in row["lots"].items()]
        holds = [{"holdId": key, **hold} for key, hold in row["holds"].items()]
        return {
            "exists": True,
            "lots": sorted(lots, key=lambda lot: (lot["expiryTime"], lot["lotId"])),
            "holds": sorted(holds, key=lambda hold: (hold["endTime"], hold["holdId"])),
        }

    @classmethod
    def due(cls, now: str) -> list[str]:
        """The accounts with a lot that has expired or a hold that has ended at the time `now`."""
        return sorted(
            key
            for key, row in cls.ROWS.all().items()
            if any(lot["expiryTime"] <= now for lot in row["lots"].values())
            or any(hold["endTime"] <= now for hold in row["holds"].values())
        )

    def changed(self, event: Any) -> None:
        self.ROWS.change(event.account_id, event, self.START, lambda row: LOT_CHANGES[type(event)](row, event))


_applies(ExpiringLotsView, [*KINDS, ExpiryExtended], "changed")


class LiabilityView(View):
    """One row for each program and month."""

    view_name = "rewards_liability"
    reads = ("pointsAccount",)

    ROWS = Rows()
    SEEN = Rows()
    START: dict[str, Any] = {"earned": 0, "redeemed": 0, "expired": 0, "net": 0}

    @classmethod
    def clear(cls) -> None:
        cls.ROWS.clear()
        cls.SEEN.clear()

    @classmethod
    def read(cls, program: str) -> dict[str, Any]:
        months = sorted((key, row) for key, row in cls.ROWS.all().items() if key.startswith(f"{program}|"))
        if not months:
            return {"exists": False}
        outstanding = 0
        rows = []
        for key, row in months:
            outstanding += row["net"]
            rows.append(
                {
                    "month": key.split("|", 1)[1],
                    "earned": row["earned"],
                    "redeemed": row["redeemed"],
                    "expired": row["expired"],
                    "outstanding": outstanding,
                }
            )
        return {"exists": True, "months": rows}

    def changed(self, event: Any) -> None:
        def seen(_row: dict[str, Any]) -> None:
            key = f"{program_of(event.account_id)}|{command_time(event)[:7]}"
            self.ROWS.update(key, self.START, lambda row: _count(row, event))

        self.SEEN.change(event.account_id, event, {}, seen)


def _count(row: dict[str, Any], event: Any) -> None:
    row["net"] += changes(event)[0]
    if isinstance(event, PointsEarned):
        row["earned"] += event.points
    elif isinstance(event, PointsAdjusted) and event.points > 0:
        row["earned"] += event.points
    elif isinstance(event, PointsRedeemed):
        row["redeemed"] += event.points
    elif isinstance(event, RedemptionRefunded):
        row["redeemed"] -= event.points
    elif isinstance(event, PointsExpired | PointsForfeited):
        row["expired"] += event.points


_applies(LiabilityView, list(KINDS), "changed")
