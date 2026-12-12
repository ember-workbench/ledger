"""The account fixture of the runtime suite (conformance/runtime/fixture.md).

Import this module only in tests: it registers the message types of the fixture.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from datetime import datetime
from typing import Any

from ..clock import Clock
from ..entity import Entity
from ..fields import field
from ..handler import Handler, handle
from ..message import Command, Event, Rejection, Reservation
from ..message_store import MessageStore
from ..presenter import Presenter
from ..process import Process, Source, on
from ..projection import Projection, apply
from ..runtime import Runtime
from ..view import View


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


# The transfer component


class Transfer(Entity):
    id = field.string()
    source_id = field.string()
    target_id = field.string()
    amount = field.integer(default=0)
    status = field.string()
    reason = field.string()

    def is_started(self) -> bool:
        return bool(self.status == "started")


class TransferStarted(Event):
    type = "TransferStarted"
    transfer_id = field.string(required=True)
    source_id = field.string(required=True)
    target_id = field.string(required=True)
    amount = field.integer(required=True)


class TransferCompleted(Event):
    type = "TransferCompleted"
    transfer_id = field.string(required=True)


class TransferFailed(Event):
    type = "TransferFailed"
    transfer_id = field.string(required=True)
    reason = field.string(required=True)


class StartTransfer(Command):
    type = "transfer.start"
    id_field = "transfer_id"

    transfer_id = field.string(required=True)
    source_id = field.string(required=True)
    target_id = field.string(required=True)
    amount = field.integer(required=True)


class CompleteTransfer(Command):
    type = "transfer.complete"
    id_field = "transfer_id"

    transfer_id = field.string(required=True)


class FailTransfer(Command):
    type = "transfer.fail"
    id_field = "transfer_id"

    transfer_id = field.string(required=True)
    reason = field.string(required=True)


class TransferProjection(Projection):
    entity_class = Transfer

    @apply(TransferStarted)
    def started(self, transfer: Transfer, started: TransferStarted) -> None:
        transfer.id = started.transfer_id
        transfer.source_id = started.source_id
        transfer.target_id = started.target_id
        transfer.amount = started.amount
        transfer.status = "started"

    @apply(TransferCompleted)
    def completed(self, transfer: Transfer, _completed: TransferCompleted) -> None:
        transfer.status = "completed"

    @apply(TransferFailed)
    def failed(self, transfer: Transfer, failed: TransferFailed) -> None:
        transfer.status = "failed"
        transfer.reason = failed.reason


class TransferHandler(Handler):
    category = "transfer"
    projection = TransferProjection

    @handle(StartTransfer)
    def start(self, command: StartTransfer, transfer: Transfer) -> None:
        if transfer.status is None:
            self.write(TransferStarted.follow(command))

    @handle(CompleteTransfer)
    def complete(self, command: CompleteTransfer, transfer: Transfer) -> None:
        if transfer.is_started():
            self.write(TransferCompleted.follow(command))

    @handle(FailTransfer)
    def fail(self, command: FailTransfer, transfer: Transfer) -> None:
        if transfer.is_started():
            self.write(TransferFailed.follow(command))


# The views. The rows are in memory.


class Rows:
    def __init__(self) -> None:
        self._rows: dict[str, dict[str, Any]] = {}
        self._lock = threading.Lock()

    def clear(self) -> None:
        with self._lock:
            self._rows.clear()

    def read(self, row_id: str) -> dict[str, Any]:
        with self._lock:
            row = self._rows.get(row_id)
            return {**row, "exists": True} if row else {"exists": False}

    def all(self) -> dict[str, dict[str, Any]]:
        with self._lock:
            return {key: dict(row) for key, row in self._rows.items()}

    def change(
        self, row_id: str, event: Any, change: Callable[[dict[str, Any]], None], start: dict[str, Any] | None = None
    ) -> None:
        """Changes a row with the event, unless the row has the event already."""
        with self._lock:
            row = self._rows.get(row_id)
            if row is None and start is not None:
                row = self._rows[row_id] = dict(start)
            if row is None or row["version"] >= event.position:
                return
            change(row)
            row["version"] = event.position


def _add(key: str, amount: int) -> Callable[[dict[str, Any]], None]:
    def change(row: dict[str, Any]) -> None:
        row[key] += amount

    return change


def _set(key: str, value: Any) -> Callable[[dict[str, Any]], None]:
    def change(row: dict[str, Any]) -> None:
        row[key] = value

    return change


class AccountBalances(View):
    view_name = "account_balances"
    reads = ("account",)
    mode = "inline"

    ROWS = Rows()

    @classmethod
    def clear(cls) -> None:
        cls.ROWS.clear()

    @classmethod
    def read(cls, account_id: str) -> dict[str, Any]:
        return cls.ROWS.read(account_id)

    @classmethod
    def open_ids(cls) -> list[str]:
        return sorted(key for key, row in cls.ROWS.all().items() if row["status"] == "open")

    @apply(AccountOpened)
    def opened(self, opened: AccountOpened) -> None:
        self.ROWS.change(opened.account_id, opened, lambda row: None, start={"balance": 0, "status": "open", "version": -1})

    @apply(Deposited)
    def deposited(self, deposited: Deposited) -> None:
        if deposited.amount == 13:
            raise RuntimeError("The view fails on a deposit of 13")
        self.ROWS.change(deposited.account_id, deposited, _add("balance", deposited.amount))

    @apply(Withdrawn)
    def withdrawn(self, withdrawn: Withdrawn) -> None:
        self.ROWS.change(withdrawn.account_id, withdrawn, _add("balance", -withdrawn.amount))

    @apply(AccountClosed)
    def closed(self, closed: AccountClosed) -> None:
        self.ROWS.change(closed.account_id, closed, _set("status", "closed"))


class AccountActivity(View):
    view_name = "account_activity"
    reads = ("account",)

    ROWS = Rows()
    START = {"deposits": 0, "withdrawals": 0, "version": -1}

    @classmethod
    def clear(cls) -> None:
        cls.ROWS.clear()

    @classmethod
    def read(cls, account_id: str) -> dict[str, Any]:
        return cls.ROWS.read(account_id)

    @apply(Deposited)
    def deposited(self, deposited: Deposited) -> None:
        self.ROWS.change(deposited.account_id, deposited, _add("deposits", 1), start=self.START)

    @apply(Withdrawn)
    def withdrawn(self, withdrawn: Withdrawn) -> None:
        self.ROWS.change(withdrawn.account_id, withdrawn, _add("withdrawals", 1), start=self.START)


# The process


class TransferProcess(Process):
    process_name = "transfer"
    reads = [Source("transfer"), Source("account", correlation="transfer")]

    @on(TransferStarted)
    def started(self, started: TransferStarted) -> None:
        self.send_command(Withdraw(account_id=started.source_id, withdrawal_id=started.transfer_id, amount=started.amount))

    @on(Withdrawn)
    def withdrawn(self, withdrawn: Withdrawn) -> None:
        transfer = self.fetch("transfer", self.correlation_id)
        self.send_command(Deposit(account_id=transfer.target_id, deposit_id=transfer.id, amount=withdrawn.amount))

    @on(WithdrawalRejected)
    def withdrawal_rejected(self, rejected: WithdrawalRejected) -> None:
        self.send_command(FailTransfer(transfer_id=self.correlation_id, reason=rejected.reason))

    @on(Deposited)
    def deposited(self, deposited: Deposited) -> None:
        if deposited.deposit_id == self.correlation_id:
            self.send_command(CompleteTransfer(transfer_id=self.correlation_id))

    @on(DepositRejected)
    def deposit_rejected(self, rejected: DepositRejected) -> None:
        if rejected.deposit_id != self.correlation_id:
            return
        transfer = self.fetch("transfer", self.correlation_id)
        self.send_command(Deposit(account_id=transfer.source_id, deposit_id=f"{transfer.id}+refund", amount=transfer.amount))
        self.send_command(FailTransfer(transfer_id=transfer.id, reason=rejected.reason))


# The clock


class TouchClock(Clock):
    clock_name = "touch"
    every = 60

    def tick(self, now: datetime) -> None:
        for account_id in AccountBalances.open_ids():
            self.send_command(Touch(account_id=account_id))


def _present(account: Account, _at: datetime) -> dict[str, Any]:
    return {"balance": account.balance, "status": account.status}


PRESENTER = Presenter("account", category="account", fields={"balance": "integer", "status": "string"}, present=_present)


def runtime(message_store: MessageStore, **options: Any) -> Runtime:
    """A runtime with empty views."""
    AccountBalances.clear()
    AccountActivity.clear()
    return Runtime(
        message_store,
        handlers=[AccountHandler, TransferHandler],
        presenters=[PRESENTER],
        views=[AccountBalances, AccountActivity],
        processes=[TransferProcess],
        clocks=[TouchClock],
        **options,
    )
