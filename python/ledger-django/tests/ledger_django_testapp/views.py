"""An inline view in a table of the app. It writes in the transaction of the events."""

from __future__ import annotations

from collections.abc import Callable

from ledger_core import View, apply
from ledger_core.conformance.points import Credited, Debited, Opened

from .models import PointsBalance


class Balances(View):
    view_name = "points_balances"
    reads = ("points",)
    mode = "inline"

    @classmethod
    def clear(cls) -> None:
        PointsBalance.objects.all().delete()

    @staticmethod
    def _change(account_id: str, position: int, change: Callable[[int], int]) -> None:
        row = PointsBalance.objects.select_for_update().get(account_id=account_id)
        if row.version >= position:
            return
        row.balance = change(row.balance)
        row.version = position
        row.save()

    @apply(Opened)
    def opened(self, opened: Opened) -> None:
        PointsBalance.objects.get_or_create(account_id=opened.account_id, defaults={"balance": 0, "version": 0})

    @apply(Credited)
    def credited(self, credited: Credited) -> None:
        self._change(credited.account_id, credited.position or 0, lambda balance: balance + credited.points)

    @apply(Debited)
    def debited(self, debited: Debited) -> None:
        self._change(debited.account_id, debited.position or 0, lambda balance: balance - debited.points)
