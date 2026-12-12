"""Random sequences of commands on one account. After each command:

- the rule of the totals holds (../../domain.md), and the balance is not less than zero,
- the balance is the sum of the lots and the holds,
- the entity from the snapshots equals the entity from the full stream,
- the views agree with the entity.

LEDGER_PROPERTY_RUNS=<n> sets the count of sequences (25 by default).
LEDGER_PROPERTY_SEED=<n> runs one sequence again.
"""

from __future__ import annotations

import os
import random
from datetime import timedelta
from typing import Any

from ledger_core import Command, Host, MemoryStore, Runtime, registry
from ledger_core.testing import FixedClock

import rewards
from rewards import (
    Adjust,
    Capture,
    CloseAccount,
    Earn,
    EarnReversed,
    Expire,
    ExtendExpiry,
    OpenAccount,
    PointsAdjusted,
    PointsEarned,
    PointsExpired,
    PointsForfeited,
    PointsRedeemed,
    Redeem,
    RedemptionRefunded,
    Refund,
    ReinstateAccount,
    Release,
    Reserve,
    ReverseEarn,
    SuspendAccount,
    TransferReceived,
    TransferReturned,
    TransferSent,
)

ACCOUNT = "m1+gold"
DAY = 86_400


def points_in(event: Any) -> int:
    if isinstance(event, PointsEarned | RedemptionRefunded | TransferReceived | TransferReturned):
        return int(event.points)
    if isinstance(event, PointsAdjusted):
        return max(event.points, 0)
    return 0


def points_out(event: Any) -> int:
    if isinstance(event, PointsEarned | RedemptionRefunded):
        return int(event.debt_paid)
    if isinstance(event, PointsRedeemed | PointsExpired | PointsForfeited | TransferSent):
        return int(event.points)
    if isinstance(event, EarnReversed):
        return int(event.points + event.held_points())
    if isinstance(event, PointsAdjusted):
        return max(-event.points, 0)
    return 0


def seeds() -> list[int]:
    if os.environ.get("LEDGER_PROPERTY_SEED"):
        return [int(os.environ["LEDGER_PROPERTY_SEED"])]
    return list(range(1, int(os.environ.get("LEDGER_PROPERTY_RUNS", "25")) + 1))


def test_the_totals_hold_after_each_command() -> None:
    for seed in seeds():
        run_sequence(seed)


def run_sequence(seed: int) -> None:
    rng = random.Random(seed)
    clock = FixedClock("2026-01-01T00:00:00Z")
    store = MemoryStore()
    runtime = rewards.runtime(store, clock=clock)
    host = Host(runtime)
    ids: dict[str, list[str]] = {"earn": [], "hold": [], "redemption": []}
    runtime.send_command(OpenAccount(account_id=ACCOUNT))
    for step in range(60):
        clock.advance(rng.randint(0, 3 * 3600) if rng.random() < 0.9 else rng.randint(0, 10 * DAY))
        command = next_command(rng, step, clock, ids)
        result = runtime.send_command(command, mode="direct")
        remember(ids, command, result)
        settle(host)
        check(store, runtime, f"seed {seed}, step {step}, {command.message_type()} {command.to_data()}")


def next_command(rng: random.Random, step: int, clock: FixedClock, ids: dict[str, list[str]]) -> Command:
    def at(seconds: int) -> str:
        return rewards.time(clock.now + timedelta(seconds=seconds))

    def pick(kind: str) -> str:
        if not ids[kind] or rng.random() < 0.1:
            return f"x{step}"
        return rng.choice(ids[kind][-3:])

    roll = rng.randrange(100)
    if roll < 25:
        available = at(rng.randint(1, 5) * DAY) if rng.random() < 0.3 else None
        return Earn(
            account_id=ACCOUNT,
            reference=f"o{step}",
            points=rng.randint(1, 100),
            source="purchase",
            expiry_time=at(rng.randint(1, 60) * DAY),
            available_time=available,
        )
    if roll < 40:
        return Redeem(account_id=ACCOUNT, redemption_id=f"r{step}", points=rng.randint(1, 120))
    if roll < 50:
        return Reserve(account_id=ACCOUNT, hold_id=f"h{step}", points=rng.randint(1, 80), end_time=at(rng.randint(1, 72) * 3600))
    if roll < 55:
        return Capture(account_id=ACCOUNT, hold_id=pick("hold"))
    if roll < 60:
        return Release(account_id=ACCOUNT, hold_id=pick("hold"))
    if roll < 66:
        return ReverseEarn(account_id=ACCOUNT, reference=pick("earn"))
    if roll < 72:
        return Refund(account_id=ACCOUNT, redemption_id=pick("redemption"))
    if roll < 80:
        points = rng.randint(1, 50) if rng.random() < 0.5 else -rng.randint(1, 80)
        expiry = at(rng.randint(1, 60) * DAY) if points > 0 else None
        return Adjust(account_id=ACCOUNT, adjustment_id=f"j{step}", points=points, reason_code="test", expiry_time=expiry)
    if roll < 90:
        return Expire(account_id=ACCOUNT)
    if roll < 95:
        return ExtendExpiry(account_id=ACCOUNT, expiry_time=at(rng.randint(1, 90) * DAY))
    if roll < 97:
        return SuspendAccount(account_id=ACCOUNT)
    if roll < 99:
        return ReinstateAccount(account_id=ACCOUNT)
    return CloseAccount(account_id=ACCOUNT) if rng.random() < 0.3 else Expire(account_id=ACCOUNT)


def remember(ids: dict[str, list[str]], command: Command, result: Any) -> None:
    if result.status != "accepted" or not result.events:
        return
    if isinstance(command, Earn):
        ids["earn"].append(command.reference)
    elif isinstance(command, Reserve):
        ids["hold"].append(command.hold_id)
    elif isinstance(command, Redeem):
        ids["redemption"].append(command.redemption_id)
    elif isinstance(command, Capture):
        ids["redemption"].append(command.hold_id)
        ids["hold"].remove(command.hold_id)
    elif isinstance(command, Release):
        ids["hold"].remove(command.hold_id)


def settle(host: Host) -> None:
    for _ in range(20):
        if sum(host.consume().values()) == 0:
            return


def check(store: MemoryStore, runtime: Runtime, label: str) -> None:
    events = []
    for message in store.read_stream(f"pointsAccount-{ACCOUNT}"):
        event_class = registry.find(message.type)
        if event_class is not None:
            events.append(event_class.build(message))
    entities = runtime.store_for("pointsAccount")
    account, _version, _info = entities.fetch(ACCOUNT, use_cache=False)
    full, _version, _info = entities.fetch(ACCOUNT, use_cache=False, snapshots=False)

    assert sum(map(points_in, events)) - sum(map(points_out, events)) == account.balance, f"{label}: the totals"
    assert account.balance >= 0, label
    assert account.debt >= 0, label
    assert all(lot.remaining >= 0 for lot in account.lots), f"{label}: a lot is less than zero"
    assert sum(lot.remaining for lot in account.lots) + account.reserved == account.balance, f"{label}: the lots"
    assert sum(hold.points for hold in account.holds) == account.reserved, f"{label}: the holds"
    for hold in account.holds:
        assert sum(item.points for item in hold.allocations) == hold.points, f"{label}: a hold"
    assert full.to_data() == account.to_data(), f"{label}: the snapshot"

    row = rewards.BalancesView.read(ACCOUNT)
    assert [row["balance"], row["reserved"], row["debt"], row["status"]] == [
        account.balance,
        account.reserved,
        account.debt,
        account.status,
    ], f"{label}: the balances view"
    statement = rewards.StatementView.read(ACCOUNT)
    if statement["exists"]:
        assert statement["rows"][-1]["balance"] == account.balance, f"{label}: the statement"
    lots = rewards.ExpiringLotsView.read(ACCOUNT)
    view_points = sum(lot["points"] for lot in lots.get("lots", []))
    assert view_points == sum(lot.remaining for lot in account.lots), f"{label}: the expiring lots"
