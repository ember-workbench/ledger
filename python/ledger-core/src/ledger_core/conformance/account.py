"""The account fixture of the runtime suite (conformance/runtime/fixture.md).

Import this module only in tests: it registers the message types of the fixture.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..entity import Entity
from ..fields import field
from ..handler import Handler, handle
from ..message import Command, Event, Rejection, Reservation
from ..message_store import MessageStore
from ..presenter import Presenter
from ..projection import Projection, apply
from ..runtime import Runtime


class Account(Entity):
    schema_version = 1
    snapshot_every = 10

    id = field.string()
    customer_id = field.string()
    balance = field.integer(default=0)
    status = field.string()

    def is_open(self) -> bool:
        return bool(self.status == "open")

    def is_closed(self) -> bool:
        return bool(self.status == "closed")

    def has_funds(self, amount: int) -> bool:
        return bool(self.balance >= amount)


# Events


class AccountOpened(Event):
    type = "AccountOpened"
    account_id = field.string(required=True)
    customer_id = field.string(required=True)


def _value_to_amount(data: dict[str, Any]) -> dict[str, Any]:
    data["amount"] = data.pop("value", None)
    return data


class Deposited(Event):
    type = "Deposited"
    schema_version = 2
    upcasters = {1: _value_to_amount}

    account_id = field.string(required=True)
    deposit_id = field.string(required=True)
    amount = field.integer(required=True)


class Withdrawn(Event):
    type = "Withdrawn"
    account_id = field.string(required=True)
    withdrawal_id = field.string(required=True)
    amount = field.integer(required=True)


class AccountClosed(Event):
    type = "AccountClosed"
    account_id = field.string(required=True)


class OpenRejected(Event):
    type = "OpenRejected"
    account_id = field.string()
    customer_id = field.string()
    reason = field.string(required=True)


class DepositRejected(Event):
    type = "DepositRejected"
    account_id = field.string()
    deposit_id = field.string()
    amount = field.integer()
    reason = field.string(required=True)


class WithdrawalRejected(Event):
    type = "WithdrawalRejected"
    account_id = field.string()
    withdrawal_id = field.string()
    amount = field.integer()
    reason = field.string(required=True)


class CloseRejected(Event):
    type = "CloseRejected"
    account_id = field.string()
    reason = field.string(required=True)


# Commands


class Open(Command):
    type = "account.open"
    id_field = "account_id"
    rejects = [Rejection(OpenRejected, ["already_open"])]

    account_id = field.string(required=True)
    customer_id = field.string(required=True)


class Deposit(Command):
    type = "account.deposit"
    id_field = "account_id"
    reserve = Reservation("deposit_reference", "deposit_id", DepositRejected)
    rejects = [Rejection(DepositRejected, ["not_open"])]

    account_id = field.string(required=True)
    deposit_id = field.string(required=True)
    amount = field.integer(required=True)


class Withdraw(Command):
    type = "account.withdraw"
    id_field = "account_id"
    rejects = [Rejection(WithdrawalRejected, ["not_open", "insufficient_funds"])]

    account_id = field.string(required=True)
    withdrawal_id = field.string(required=True)
    amount = field.integer(required=True)


class Close(Command):
    type = "account.close"
    id_field = "account_id"
    rejects = [Rejection(CloseRejected, ["not_open", "balance_not_zero"])]

    account_id = field.string(required=True)


class Touch(Command):
    type = "account.touch"
    id_field = "account_id"

    account_id = field.string(required=True)


class AccountProjection(Projection):
    entity_class = Account

    @apply(AccountOpened)
    def opened(self, account: Account, opened: AccountOpened) -> None:
        account.id = opened.account_id
        account.customer_id = opened.customer_id
        account.status = "open"

    @apply(Deposited)
    def deposited(self, account: Account, deposited: Deposited) -> None:
        account.balance += deposited.amount

    @apply(Withdrawn)
    def withdrawn(self, account: Account, withdrawn: Withdrawn) -> None:
        account.balance -= withdrawn.amount

    @apply(AccountClosed)
    def closed(self, account: Account, _closed: AccountClosed) -> None:
        account.status = "closed"


class AccountHandler(Handler):
    category = "account"
    projection = AccountProjection

    @handle(Open)
    def open(self, command: Open, account: Account) -> None:
        if account.is_open() or account.is_closed():
            self.reject(OpenRejected, command, reason="already_open")
            return
        self.write(AccountOpened.follow(command))

    @handle(Deposit)
    def deposit(self, command: Deposit, account: Account) -> None:
        if not account.is_open():
            self.reject(DepositRejected, command, reason="not_open")
            return
        self.write(Deposited.follow(command))

    @handle(Withdraw)
    def withdraw(self, command: Withdraw, account: Account) -> None:
        if not account.is_open():
            self.reject(WithdrawalRejected, command, reason="not_open")
            return
        if not account.has_funds(command.amount):
            self.reject(WithdrawalRejected, command, reason="insufficient_funds")
            return
        self.write(Withdrawn.follow(command))

    @handle(Close)
    def close(self, command: Close, account: Account) -> None:
        if not account.is_open():
            self.reject(CloseRejected, command, reason="not_open")
            return
        if account.balance != 0:
            self.reject(CloseRejected, command, reason="balance_not_zero")
            return
        self.write(AccountClosed.follow(command))

    @handle(Touch)
    def touch(self, command: Touch, account: Account) -> None:
        return None


def _present(account: Account, _at: datetime) -> dict[str, Any]:
    return {"balance": account.balance, "status": account.status}


PRESENTER = Presenter("account", category="account", fields={"balance": "integer", "status": "string"}, present=_present)


def runtime(message_store: MessageStore, **options: Any) -> Runtime:
    return Runtime(message_store, handlers=[AccountHandler], presenters=[PRESENTER], **options)
