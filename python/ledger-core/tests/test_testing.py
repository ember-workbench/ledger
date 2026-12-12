"""The testing kit: handlers on their own, controls, the fixed clock and the harness."""

from __future__ import annotations

from datetime import UTC, datetime

from ledger_core.conformance.account import (
    AccountActivity,
    AccountHandler,
    AccountOpened,
    AccountProjection,
    Deposit,
    StartTransfer,
    TouchClock,
    TransferHandler,
    TransferProcess,
    Withdraw,
)
from ledger_core.testing import FixedClock, Harness, controls, handle, project


def opened() -> AccountOpened:
    return AccountOpened(account_id="a1", customer_id="c1")


def test_handle_runs_a_handler_on_the_given_events() -> None:
    result = handle(AccountHandler, Deposit(account_id="a1", deposit_id="d1", amount=5), given=[opened()])
    assert result.accepted
    assert result.types == ["Deposited"]
    assert result.entity.balance == 5


def test_handle_gives_a_rejection_and_its_reason() -> None:
    result = handle(AccountHandler, Withdraw(account_id="a1", withdrawal_id="w1", amount=5), given=[opened()])
    assert result.rejected
    assert result.types == ["WithdrawalRejected"]
    assert result.reason == "insufficient_funds"
    assert result.entity.balance == 0


def test_handle_gives_the_command_a_time_and_the_events_have_it() -> None:
    command = Deposit(account_id="a1", deposit_id="d1", amount=5)
    result = handle(AccountHandler, command, given=[opened()], time="2026-03-01T10:00:00Z")
    assert [event.metadata["commandTime"] for event in result.events] == ["2026-03-01T10:00:00.000Z"]
    assert AccountHandler(command, project(AccountProjection, [])).time == datetime(2026, 3, 1, 10, tzinfo=UTC)


def test_the_time_of_a_command_without_command_time_is_its_stored_time() -> None:
    command = Deposit(account_id="a1", deposit_id="d1", amount=5)
    command.time = datetime(2026, 4, 1, 12, tzinfo=UTC)
    assert AccountHandler(command, project(AccountProjection, [])).time == datetime(2026, 4, 1, 12, tzinfo=UTC)


def test_project_applies_events_and_upcasts_the_stored_form() -> None:
    old = controls.message_data(
        type="Deposited", data={"accountId": "a1", "depositId": "d", "value": 7}, metadata={"schemaVersion": 1}
    )
    entity = project(AccountProjection, [opened(), old])
    assert (entity.balance, entity.status) == (7, "open")


def test_controls_are_the_same_in_each_run() -> None:
    assert controls.id("x") == controls.id("x")
    assert controls.id("x") != controls.id("y")
    assert controls.time(60) == datetime(2026, 1, 1, 0, 1, tzinfo=UTC)


def test_the_harness_runs_given_when_then_with_a_fixed_clock() -> None:
    AccountActivity.clear()
    harness = Harness(
        handlers=[AccountHandler, TransferHandler], processes=[TransferProcess], clocks=[TouchClock], views=[AccountActivity]
    )
    harness.given("account-a1", opened())
    harness.given("account-b1", AccountOpened(account_id="b1", customer_id="c2"))
    assert harness.when(Deposit(account_id="a1", deposit_id="d1", amount=50)).status == "accepted"

    harness.when(StartTransfer(transfer_id="t1", source_id="a1", target_id="b1", amount=20))
    counts = harness.settle()
    assert counts["processed"] == 3
    assert (harness.entity("account", "a1").balance, harness.entity("account", "b1").balance) == (30, 20)
    assert harness.types("transfer-t1") == ["TransferStarted", "ledger.handled", "TransferCompleted", "ledger.handled"]
    assert AccountActivity.read("a1") == {"exists": True, "deposits": 1, "withdrawals": 1, "version": 3}

    assert harness.clock() == datetime(2026, 1, 1, tzinfo=UTC)
    harness.clock.advance(90)
    assert harness.runtime.clock() == datetime(2026, 1, 1, 0, 1, 30, tzinfo=UTC)
    assert harness.publisher.on("ledger.entity.account-a1")


def test_the_fixed_clock_reads_a_time_string() -> None:
    clock = FixedClock("2026-03-01T10:00:00Z")
    assert clock() == datetime(2026, 3, 1, 10, tzinfo=UTC)
    clock.set("2026-03-02T00:00:00+00:00")
    assert clock().day == 2
