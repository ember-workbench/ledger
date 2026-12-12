"""A small points domain for the tests of the framework packages. The Rails and Node packages
test the same commands. It is not the demo.

Import this module only in tests: it registers the message types of the domain. The presenter
allows only the user "alice".
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..entity import Entity
from ..fields import field
from ..handler import Handler, handle
from ..message import Command, Event, Rejection, Reservation
from ..presenter import Presenter
from ..projection import Projection, apply


class Account(Entity):
    id = field.string()
    owner = field.string()
    balance = field.integer(default=0)
    status = field.string()

    def is_open(self) -> bool:
        return bool(self.status == "open")


class Opened(Event):
    type = "points.opened"
    account_id = field.string(required=True)
    owner = field.string(required=True)


class Credited(Event):
    type = "points.credited"
    account_id = field.string(required=True)
    credit_id = field.string(required=True)
    points = field.integer(required=True)


class Debited(Event):
    type = "points.debited"
    account_id = field.string(required=True)
    debit_id = field.string(required=True)
    points = field.integer(required=True)


class CreditRejected(Event):
    type = "points.credit_rejected"
    account_id = field.string()
    credit_id = field.string()
    points = field.integer()
    reason = field.string(required=True)


class DebitRejected(Event):
    type = "points.debit_rejected"
    account_id = field.string()
    debit_id = field.string()
    points = field.integer()
    reason = field.string(required=True)


class Open(Command):
    type = "points.open"
    title = "Open a points account"
    id_field = "account_id"

    @staticmethod
    def allowed(user: Any, context: dict[str, str]) -> bool:
        return user is not None

    account_id = field.string(required=True)
    owner = field.string(required=True)


class Credit(Command):
    type = "points.credit"
    title = "Credit points"
    id_field = "account_id"
    entity_from = "points_account"
    reserve = Reservation("credit_reference", "credit_id", CreditRejected)
    rejects = [Rejection(CreditRejected, ["not_open"])]

    account_id = field.string(required=True)
    credit_id = field.string(required=True)
    points = field.integer(required=True)


class Debit(Command):
    type = "points.debit"
    title = "Debit points"
    id_field = "account_id"
    entity_from = "points_account"
    mode = "async"
    rejects = [Rejection(DebitRejected, ["not_open", "insufficient_points"])]

    account_id = field.string(required=True)
    debit_id = field.string(required=True)
    points = field.integer(required=True)


class PointsProjection(Projection):
    entity_class = Account

    @apply(Opened)
    def opened(self, account: Account, opened: Opened) -> None:
        account.id = opened.account_id
        account.owner = opened.owner
        account.status = "open"

    @apply(Credited)
    def credited(self, account: Account, credited: Credited) -> None:
        account.balance += credited.points

    @apply(Debited)
    def debited(self, account: Account, debited: Debited) -> None:
        account.balance -= debited.points


class PointsHandler(Handler):
    category = "points"
    projection = PointsProjection

    @handle(Open)
    def open(self, command: Open, _account: Account) -> None:
        self.write(Opened.follow(command))

    @handle(Credit)
    def credit(self, command: Credit, account: Account) -> None:
        if not account.is_open():
            self.reject(CreditRejected, command, reason="not_open")
            return
        self.write(Credited.follow(command))

    @handle(Debit)
    def debit(self, command: Debit, account: Account) -> None:
        if not account.is_open():
            self.reject(DebitRejected, command, reason="not_open")
            return
        if account.balance < command.points:
            self.reject(DebitRejected, command, reason="insufficient_points")
            return
        self.write(Debited.follow(command))


def _present(account: Account, _at: datetime) -> dict[str, Any]:
    return {"balance": account.balance, "status": account.status}


PRESENTER = Presenter(
    "points_account",
    category="points",
    fields={"balance": "integer", "status": "string"},
    allowed=lambda user, _id: user == "alice",
    present=_present,
)
