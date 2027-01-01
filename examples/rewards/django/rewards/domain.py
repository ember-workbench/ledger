"""The rewards registry of the demo (../../domain.md): the messages, the account and the transfer.

Plain Python on ledger_core: the Django and FastAPI apps of the demo use it, and the tests run it
on the memory store.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from ledger_core import (
    Command,
    Entity,
    Event,
    Handler,
    Model,
    Process,
    Projection,
    Rejection,
    Reservation,
    Source,
    apply,
    field,
    handle,
    on,
)
from ledger_core.message import format_time

#: The term of a lot that comes back from a refund after its expiry time.
GRACE_DAYS = 30


def time(value: datetime | str) -> str:
    """A time in the form of the data: ISO 8601, UTC, with milliseconds."""
    return format_time(value)


def add_days(value: str, days: int) -> str:
    return time(datetime.fromisoformat(value) + timedelta(days=days))


def program_of(account_id: str) -> str:
    """The program of an account ID `<member>+<program>`."""
    parts = str(account_id).split("+", 1)
    return parts[1] if len(parts) > 1 else ""


# Values


class Allocation(Model):
    """A part of a lot: in a hold, a redemption, a transfer or a new lot."""

    lot_id = field.string()
    points = field.integer(default=0)
    expiry_time = field.string()


class Lot(Model):
    """The points of one earn, with their expiry time."""

    lot_id = field.string()
    points = field.integer(default=0)
    remaining = field.integer(default=0)
    expired = field.integer(default=0)
    debt_paid = field.integer(default=0)
    earned_time = field.string()
    available_time = field.string()
    expiry_time = field.string()
    source = field.string()
    reversed = field.boolean(default=False)

    def is_spendable(self, now: str) -> bool:
        return not self.reversed and self.remaining > 0 and (self.available_time or "") <= now and not self.has_expired(now)

    def is_live(self, now: str) -> bool:
        """True when the lot has points that count, also when they are not available yet."""
        return not self.reversed and self.remaining > 0 and not self.has_expired(now)

    def has_expired(self, now: str) -> bool:
        return bool((self.expiry_time or "") <= now)

    def debit_key(self) -> tuple[str, str, str]:
        return (self.expiry_time or "", self.earned_time or "", self.lot_id or "")


class Hold(Model):
    hold_id = field.string()
    points = field.integer(default=0)
    end_time = field.string()
    allocations = field.value(Allocation, array=True, default=list)

    def has_ended(self, now: str) -> bool:
        return bool((self.end_time or "") <= now)


class Redemption(Model):
    redemption_id = field.string()
    points = field.integer(default=0)
    allocations = field.value(Allocation, array=True, default=list)
    refunded = field.boolean(default=False)


class HeldPoints(Model):
    """The points of a lot in one hold, that a reversal takes."""

    hold_id = field.string()
    points = field.integer(default=0)


def allocation(lot_id: str, points: int, expiry_time: str | None = None) -> Allocation:
    return Allocation(lot_id=lot_id, points=points, expiry_time=expiry_time)


# The events of an account


class AccountEvent(Event):
    account_id = field.string(required=True)


class AccountOpened(AccountEvent):
    type = "AccountOpened"
    program = field.string()


class PointsEarned(AccountEvent):
    type = "PointsEarned"
    reference = field.string(required=True)
    points = field.integer(required=True)
    debt_paid = field.integer(default=0)
    earned_time = field.string()
    available_time = field.string()
    expiry_time = field.string()
    source = field.string()


class PointsRedeemed(AccountEvent):
    type = "PointsRedeemed"
    redemption_id = field.string(required=True)
    points = field.integer(required=True)
    allocations = field.value(Allocation, array=True, default=list)
    hold_id = field.string()


class PointsReserved(AccountEvent):
    type = "PointsReserved"
    hold_id = field.string(required=True)
    points = field.integer(required=True)
    allocations = field.value(Allocation, array=True, default=list)
    end_time = field.string()


class ReservationReleased(AccountEvent):
    type = "ReservationReleased"
    hold_id = field.string(required=True)
    points = field.integer(required=True)
    allocations = field.value(Allocation, array=True, default=list)


class HoldEnded(AccountEvent):
    type = "HoldEnded"
    hold_id = field.string(required=True)
    points = field.integer(required=True)
    allocations = field.value(Allocation, array=True, default=list)


class EarnReversed(AccountEvent):
    type = "EarnReversed"
    reference = field.string(required=True)
    points = field.integer(required=True)
    held = field.value(HeldPoints, array=True, default=list)
    debt = field.integer(default=0)

    def held_points(self) -> int:
        return sum(held.points for held in self.held)


class RedemptionRefunded(AccountEvent):
    type = "RedemptionRefunded"
    redemption_id = field.string(required=True)
    points = field.integer(required=True)
    allocations = field.value(Allocation, array=True, default=list)
    new_lots = field.value(Allocation, array=True, default=list)
    debt_paid = field.integer(default=0)


class PointsAdjusted(AccountEvent):
    type = "PointsAdjusted"
    adjustment_id = field.string(required=True)
    points = field.integer(required=True)
    reason_code = field.string()
    expiry_time = field.string()
    allocations = field.value(Allocation, array=True, default=list)


class PointsExpired(AccountEvent):
    type = "PointsExpired"
    lot_id = field.string(required=True)
    points = field.integer(required=True)


class ExpiryExtended(AccountEvent):
    type = "ExpiryExtended"
    lot_id = field.string(required=True)
    expiry_time = field.string(required=True)


class AccountSuspended(AccountEvent):
    type = "AccountSuspended"


class AccountReinstated(AccountEvent):
    type = "AccountReinstated"


class AccountClosed(AccountEvent):
    type = "AccountClosed"


class PointsForfeited(AccountEvent):
    type = "PointsForfeited"
    points = field.integer(required=True)


class TransferSent(AccountEvent):
    type = "TransferSent"
    transfer_id = field.string(required=True)
    points = field.integer(required=True)
    allocations = field.value(Allocation, array=True, default=list)


class TransferReceived(AccountEvent):
    type = "TransferReceived"
    transfer_id = field.string(required=True)
    points = field.integer(required=True)
    lots = field.value(Allocation, array=True, default=list)


class TransferReturned(AccountEvent):
    type = "TransferReturned"
    transfer_id = field.string(required=True)
    points = field.integer(required=True)
    lots = field.value(Allocation, array=True, default=list)


# Rejections. Each has a reason.


class EarnRejected(AccountEvent):
    type = "EarnRejected"
    reference = field.string()
    reason = field.string(required=True)


class RedemptionRejected(AccountEvent):
    type = "RedemptionRejected"
    redemption_id = field.string()
    reason = field.string(required=True)


class ReservationRejected(AccountEvent):
    type = "ReservationRejected"
    hold_id = field.string()
    reason = field.string(required=True)


class CaptureRejected(AccountEvent):
    type = "CaptureRejected"
    hold_id = field.string()
    reason = field.string(required=True)


class ReversalRejected(AccountEvent):
    type = "ReversalRejected"
    reference = field.string()
    reason = field.string(required=True)


class RefundRejected(AccountEvent):
    type = "RefundRejected"
    redemption_id = field.string()
    reason = field.string(required=True)


class AdjustmentRejected(AccountEvent):
    type = "AdjustmentRejected"
    adjustment_id = field.string()
    reason = field.string(required=True)


class TransferDeclined(AccountEvent):
    type = "TransferDeclined"
    transfer_id = field.string()
    reason = field.string(required=True)


class TransferRefused(AccountEvent):
    type = "TransferRefused"
    transfer_id = field.string()
    reason = field.string(required=True)
    lots = field.value(Allocation, array=True, default=list)


# The events of a transfer


class TransferStarted(Event):
    type = "TransferStarted"
    transfer_id = field.string(required=True)
    source_id = field.string(required=True)
    target_id = field.string(required=True)
    points = field.integer(required=True)


class TransferCompleted(Event):
    type = "TransferCompleted"
    transfer_id = field.string(required=True)


class TransferFailed(Event):
    type = "TransferFailed"
    transfer_id = field.string(required=True)
    reason = field.string(required=True)


# The commands of an account

STATUS_REASONS = ["not_open", "closed", "suspended"]


class AccountCommand(Command):
    category = "pointsAccount"
    id_field = "account_id"
    account_id = field.string(required=True)


# The policies of the demo. Over HTTP, the ID of the account comes from the Scribe context
# `points_account`.


@dataclass(frozen=True)
class DemoUser:
    """A user of the demo. A member has the ID of the member; the admin has `admin=True`."""

    id: str
    admin: bool = False


def member_of(account_id: str) -> str:
    """The member of an account ID `<member>+<program>`."""
    return account_id.split("+", 1)[0]


def is_admin(user: Any) -> bool:
    return getattr(user, "admin", False) is True


def member_or_admin(user: Any, context: dict[str, str]) -> bool:
    """The admin, or the member of the account in the context. The Scribe catalog asks with no
    context: then any user can see the command. A run always has the context, because the
    account is a need of the command."""
    if is_admin(user):
        return True
    if user is None:
        return False
    account = context.get("points_account")
    return account is None or member_of(account) == str(user.id)


def admin_only(user: Any, context: dict[str, str]) -> bool:
    return is_admin(user)


def internal_only(user: Any, context: dict[str, str]) -> bool:
    """A command that only a process or a clock sends. HTTP cannot send it."""
    return False


class MemberCommand(AccountCommand):
    """A command that the member of the account or the admin sends."""

    entity_from = "points_account"
    allowed = staticmethod(member_or_admin)  # type: ignore[assignment]


class AdminCommand(AccountCommand):
    """A command that only the admin sends."""

    entity_from = "points_account"
    allowed = staticmethod(admin_only)  # type: ignore[assignment]


class InternalCommand(AccountCommand):
    allowed = staticmethod(internal_only)  # type: ignore[assignment]


class OpenAccount(MemberCommand):
    type = "points.open_account"
    title = "Open a points account"


class Earn(MemberCommand):
    type = "points.earn"
    title = "Earn points"
    mode = "async"
    reserve = Reservation("earnReference", "reference", EarnRejected)
    rejects = [Rejection(EarnRejected, ["not_open", "closed", "invalid_points"])]

    reference = field.string(required=True)
    points = field.integer(required=True)
    source = field.string(required=True)
    expiry_time = field.string(required=True)
    available_time = field.string()


class Redeem(MemberCommand):
    type = "points.redeem"
    title = "Redeem points"
    rejects = [Rejection(RedemptionRejected, [*STATUS_REASONS, "invalid_points", "duplicate_redemption", "insufficient_points"])]

    redemption_id = field.string(required=True)
    points = field.integer(required=True)


class Reserve(MemberCommand):
    type = "points.reserve"
    title = "Hold points"
    rejects = [Rejection(ReservationRejected, [*STATUS_REASONS, "invalid_points", "duplicate_hold", "insufficient_points"])]

    hold_id = field.string(required=True)
    points = field.integer(required=True)
    end_time = field.string(required=True)


class Capture(MemberCommand):
    type = "points.capture"
    title = "Capture a hold"
    rejects = [Rejection(CaptureRejected, ["not_open", "closed", "no_hold", "hold_ended"])]

    hold_id = field.string(required=True)


class Release(MemberCommand):
    type = "points.release"
    title = "Release a hold"

    hold_id = field.string(required=True)


class ReverseEarn(AdminCommand):
    type = "points.reverse_earn"
    title = "Reverse an earn"
    mode = "async"
    rejects = [Rejection(ReversalRejected, ["not_open", "closed", "no_earn"])]

    reference = field.string(required=True)


class Refund(AdminCommand):
    type = "points.refund"
    title = "Refund a redemption"
    mode = "async"
    rejects = [Rejection(RefundRejected, ["not_open", "closed", "no_redemption", "already_refunded"])]

    redemption_id = field.string(required=True)


class Adjust(AdminCommand):
    type = "points.adjust"
    title = "Adjust points"
    rejects = [
        Rejection(AdjustmentRejected, ["not_open", "closed", "invalid_points", "duplicate_adjustment", "insufficient_points"])
    ]

    adjustment_id = field.string(required=True)
    points = field.integer(required=True)
    reason_code = field.string(required=True)
    expiry_time = field.string()


class Expire(InternalCommand):
    type = "points.expire"
    mode = "async"


class ExtendExpiry(AdminCommand):
    type = "points.extend_expiry"
    title = "Extend the expiry of the lots"
    mode = "async"

    expiry_time = field.string(required=True)


class SuspendAccount(AdminCommand):
    type = "points.suspend_account"
    title = "Suspend an account"


class ReinstateAccount(AdminCommand):
    type = "points.reinstate_account"
    title = "Reinstate an account"


class CloseAccount(AdminCommand):
    type = "points.close_account"
    title = "Close an account"


class SendTransfer(InternalCommand):
    type = "points.send_transfer"
    rejects = [Rejection(TransferDeclined, [*STATUS_REASONS, "insufficient_points"])]

    transfer_id = field.string(required=True)
    points = field.integer(required=True)


class ReceiveTransfer(InternalCommand):
    type = "points.receive_transfer"
    rejects = [Rejection(TransferRefused, ["not_open", "closed"])]

    transfer_id = field.string(required=True)
    lots = field.value(Allocation, array=True, default=list)


class ReturnTransfer(InternalCommand):
    type = "points.return_transfer"

    transfer_id = field.string(required=True)
    lots = field.value(Allocation, array=True, default=list)


# The commands of a transfer


class TransferCommand(Command):
    category = "pointsTransfer"
    id_field = "transfer_id"
    transfer_id = field.string(required=True)


class Transfer(TransferCommand):
    type = "points.transfer"
    title = "Transfer points"
    mode = "async"
    allowed = staticmethod(admin_only)  # type: ignore[assignment]
    rejects = [Rejection(TransferFailed, ["invalid_points", "same_account"])]

    source_id = field.string(required=True)
    target_id = field.string(required=True)
    points = field.integer(required=True)


class CompleteTransfer(TransferCommand):
    type = "points.complete_transfer"
    allowed = staticmethod(internal_only)  # type: ignore[assignment]


class FailTransfer(TransferCommand):
    type = "points.fail_transfer"
    allowed = staticmethod(internal_only)  # type: ignore[assignment]
    reason = field.string(required=True)


# The account


class PointsAccount(Entity):
    """The entity of an account: its lots, holds and redemptions."""

    snapshot_every = 20

    id = field.string()
    program = field.string()
    status = field.string()
    balance = field.integer(default=0)
    reserved = field.integer(default=0)
    debt = field.integer(default=0)
    lots = field.value(Lot, array=True, default=list)
    holds = field.value(Hold, array=True, default=list)
    redemptions = field.value(Redemption, array=True, default=list)
    adjustments = field.string(array=True, default=list)

    def is_open(self) -> bool:
        return bool(self.status == "open")

    def is_closed(self) -> bool:
        return bool(self.status == "closed")

    def is_suspended(self) -> bool:
        return bool(self.status == "suspended")

    def lot(self, lot_id: str) -> Lot | None:
        return next((lot for lot in self.lots if lot.lot_id == lot_id), None)

    def hold(self, hold_id: str) -> Hold | None:
        return next((hold for hold in self.holds if hold.hold_id == hold_id), None)

    def redemption(self, redemption_id: str) -> Redemption | None:
        return next((redemption for redemption in self.redemptions if redemption.redemption_id == redemption_id), None)

    def status_reason(self, suspended: bool = True) -> str | None:
        """The reason that the status gives for a rejection, or None."""
        if self.status is None:
            return "not_open"
        if self.is_closed():
            return "closed"
        if suspended and self.is_suspended():
            return "suspended"
        return None

    def allocate(self, points: int, usable: Callable[[Lot], bool]) -> list[Allocation] | None:
        """The allocations of `points`, in the debit order, from the lots that `usable` accepts.
        None when the lots have less."""
        needed = points
        allocations: list[Allocation] = []
        for lot in sorted((lot for lot in self.lots if usable(lot)), key=Lot.debit_key):
            if needed == 0:
                break
            take = min(lot.remaining, needed)
            allocations.append(allocation(lot.lot_id, take, lot.expiry_time))
            needed -= take
        return allocations if needed == 0 else None

    def spendable(self, points: int, now: str) -> list[Allocation] | None:
        return self.allocate(points, lambda lot: lot.is_spendable(now))

    def removable(self, points: int, now: str) -> list[Allocation] | None:
        """The allocations of an adjustment that takes points: also from a lot that is not available yet."""
        return self.allocate(points, lambda lot: lot.is_live(now))

    def held_from(self, lot_id: str) -> list[HeldPoints]:
        """The points of a lot in each hold."""
        held = []
        for hold in self.holds:
            points = sum(item.points for item in hold.allocations if item.lot_id == lot_id)
            if points > 0:
                held.append(HeldPoints(hold_id=hold.hold_id, points=points))
        return held

    def current(self, allocations: list[Allocation]) -> list[Allocation]:
        """Allocations with the current expiry times of their lots."""
        result = []
        for item in allocations:
            lot = self.lot(item.lot_id)
            result.append(allocation(item.lot_id, item.points, lot.expiry_time if lot else item.expiry_time))
        return result


class AccountProjection(Projection):
    entity_class = PointsAccount

    @apply(AccountOpened)
    def opened(self, account: PointsAccount, opened: AccountOpened) -> None:
        account.id = opened.account_id
        account.program = opened.program
        account.status = "open"

    @apply(PointsEarned)
    def earned(self, account: PointsAccount, earned: PointsEarned) -> None:
        remaining = earned.points - earned.debt_paid
        account.lots.append(
            Lot(
                lot_id=earned.reference,
                points=earned.points,
                remaining=remaining,
                debt_paid=earned.debt_paid,
                earned_time=earned.earned_time,
                available_time=earned.available_time,
                expiry_time=earned.expiry_time,
                source=earned.source,
            )
        )
        account.debt -= earned.debt_paid
        account.balance += remaining

    @apply(PointsRedeemed)
    def redeemed(self, account: PointsAccount, redeemed: PointsRedeemed) -> None:
        if redeemed.hold_id:
            account.holds = [hold for hold in account.holds if hold.hold_id != redeemed.hold_id]
            account.reserved -= redeemed.points
        else:
            _take(account, redeemed.allocations)
        account.balance -= redeemed.points
        account.redemptions.append(
            Redemption(redemption_id=redeemed.redemption_id, points=redeemed.points, allocations=list(redeemed.allocations))
        )

    @apply(PointsReserved)
    def reserved(self, account: PointsAccount, reserved: PointsReserved) -> None:
        _take(account, reserved.allocations)
        account.holds.append(
            Hold(
                hold_id=reserved.hold_id,
                points=reserved.points,
                end_time=reserved.end_time,
                allocations=list(reserved.allocations),
            )
        )
        account.reserved += reserved.points

    @apply(ReservationReleased)
    def released(self, account: PointsAccount, released: ReservationReleased) -> None:
        _end_hold(account, released.hold_id, released.allocations, released.points)

    @apply(HoldEnded)
    def ended(self, account: PointsAccount, ended: HoldEnded) -> None:
        _end_hold(account, ended.hold_id, ended.allocations, ended.points)

    @apply(EarnReversed)
    def reversed(self, account: PointsAccount, reversed_: EarnReversed) -> None:
        lot = account.lot(reversed_.reference)
        assert lot is not None
        lot.remaining -= reversed_.points
        lot.reversed = True
        for held in reversed_.held:
            hold = account.hold(held.hold_id)
            assert hold is not None
            hold.points -= held.points
            hold.allocations = [item for item in hold.allocations if item.lot_id != lot.lot_id]
        account.reserved -= reversed_.held_points()
        account.balance -= reversed_.points + reversed_.held_points()
        account.debt += reversed_.debt

    @apply(RedemptionRefunded)
    def refunded(self, account: PointsAccount, refunded: RedemptionRefunded) -> None:
        _give(account, refunded.allocations)
        for item in refunded.new_lots:
            _add_lot(account, item, "refund", refunded)
        redemption = account.redemption(refunded.redemption_id)
        assert redemption is not None
        redemption.refunded = True
        account.debt -= refunded.debt_paid
        account.balance += refunded.points - refunded.debt_paid

    @apply(PointsAdjusted)
    def adjusted(self, account: PointsAccount, adjusted: PointsAdjusted) -> None:
        if adjusted.points > 0:
            _add_lot(account, allocation(adjusted.adjustment_id, adjusted.points, adjusted.expiry_time), "adjustment", adjusted)
        else:
            _take(account, adjusted.allocations)
        account.adjustments.append(adjusted.adjustment_id)
        account.balance += adjusted.points

    @apply(PointsExpired)
    def expired(self, account: PointsAccount, expired: PointsExpired) -> None:
        lot = account.lot(expired.lot_id)
        assert lot is not None
        lot.remaining -= expired.points
        lot.expired += expired.points
        account.balance -= expired.points

    @apply(ExpiryExtended)
    def extended(self, account: PointsAccount, extended: ExpiryExtended) -> None:
        lot = account.lot(extended.lot_id)
        assert lot is not None
        lot.expiry_time = extended.expiry_time
        for hold in account.holds:
            for item in hold.allocations:
                if item.lot_id == extended.lot_id:
                    item.expiry_time = extended.expiry_time

    @apply(AccountSuspended)
    def suspended(self, account: PointsAccount, _event: AccountSuspended) -> None:
        account.status = "suspended"

    @apply(AccountReinstated)
    def reinstated(self, account: PointsAccount, _event: AccountReinstated) -> None:
        account.status = "open"

    @apply(AccountClosed)
    def closed(self, account: PointsAccount, _event: AccountClosed) -> None:
        account.status = "closed"

    @apply(PointsForfeited)
    def forfeited(self, account: PointsAccount, forfeited: PointsForfeited) -> None:
        for lot in account.lots:
            lot.remaining = 0
        account.holds = []
        account.reserved = 0
        account.balance -= forfeited.points

    @apply(TransferSent)
    def sent(self, account: PointsAccount, sent: TransferSent) -> None:
        _take(account, sent.allocations)
        account.balance -= sent.points

    @apply(TransferReceived)
    def received(self, account: PointsAccount, received: TransferReceived) -> None:
        for item in received.lots:
            _add_lot(account, item, "transfer", received)
        account.balance += received.points

    @apply(TransferReturned)
    def returned(self, account: PointsAccount, returned: TransferReturned) -> None:
        for item in returned.lots:
            _add_lot(account, item, "transfer", returned)
        account.balance += returned.points


def _lot(account: PointsAccount, lot_id: str) -> Lot:
    lot = account.lot(lot_id)
    assert lot is not None, f"no lot {lot_id}"
    return lot


def _take(account: PointsAccount, allocations: list[Allocation]) -> None:
    for item in allocations:
        _lot(account, item.lot_id).remaining -= item.points


def _give(account: PointsAccount, allocations: list[Allocation]) -> None:
    for item in allocations:
        _lot(account, item.lot_id).remaining += item.points


def _end_hold(account: PointsAccount, hold_id: str, allocations: list[Allocation], points: int) -> None:
    _give(account, allocations)
    account.holds = [hold for hold in account.holds if hold.hold_id != hold_id]
    account.reserved -= points


def _add_lot(account: PointsAccount, item: Allocation, source: str, event: Event) -> None:
    command_time = event.metadata.get("commandTime")
    account.lots.append(
        Lot(
            lot_id=item.lot_id,
            points=item.points,
            remaining=item.points,
            earned_time=command_time,
            available_time=command_time,
            expiry_time=item.expiry_time,
            source=source,
        )
    )


def _points_reason(points: int) -> str | None:
    """The reason that a count of points to spend gives for a rejection, or None."""
    return "invalid_points" if points <= 0 else None


def _adjustment_reason(command: Adjust, account: PointsAccount) -> str | None:
    """The reason that the values of an adjustment give for a rejection, or None."""
    if command.points == 0 or (command.points > 0 and command.expiry_time is None):
        return "invalid_points"
    if command.adjustment_id in account.adjustments or account.lot(command.adjustment_id):
        return "duplicate_adjustment"
    return None


class AccountHandler(Handler):
    category = "pointsAccount"
    projection = AccountProjection

    @property
    def now(self) -> str:
        """The time of the command, in the form of the data."""
        return time(self.time)

    @handle(OpenAccount)
    def open_account(self, command: OpenAccount, account: PointsAccount) -> None:
        if account.status is None:
            self.write(AccountOpened.follow(command, program=program_of(command.account_id)))

    @handle(Earn)
    def earn(self, command: Earn, account: PointsAccount) -> None:
        reason = account.status_reason(suspended=False)
        if reason is None and command.points <= 0:
            reason = "invalid_points"
        if reason:
            self.reject(EarnRejected, command, reason=reason)
            return
        now = self.now
        self.write(
            PointsEarned.follow(
                command,
                debt_paid=min(command.points, account.debt),
                earned_time=now,
                available_time=time(command.available_time or now),
                expiry_time=time(command.expiry_time),
            )
        )

    @handle(Redeem)
    def redeem(self, command: Redeem, account: PointsAccount) -> None:
        reason = account.status_reason() or _points_reason(command.points)
        allocations = None
        if reason is None and account.redemption(command.redemption_id):
            reason = "duplicate_redemption"
        if reason is None:
            allocations = account.spendable(command.points, self.now)
            if allocations is None:
                reason = "insufficient_points"
        if reason:
            self.reject(RedemptionRejected, command, reason=reason)
            return
        self.write(PointsRedeemed.follow(command, allocations=allocations))

    @handle(Reserve)
    def reserve(self, command: Reserve, account: PointsAccount) -> None:
        reason = account.status_reason() or _points_reason(command.points)
        allocations = None
        if reason is None and (account.hold(command.hold_id) or account.redemption(command.hold_id)):
            reason = "duplicate_hold"
        if reason is None:
            allocations = account.spendable(command.points, self.now)
            if allocations is None:
                reason = "insufficient_points"
        if reason:
            self.reject(ReservationRejected, command, reason=reason)
            return
        self.write(PointsReserved.follow(command, allocations=allocations, end_time=time(command.end_time)))

    @handle(Capture)
    def capture(self, command: Capture, account: PointsAccount) -> None:
        hold = account.hold(command.hold_id)
        reason = account.status_reason(suspended=False)
        if reason is None and hold is None:
            reason = "no_hold"
        if reason is None and hold is not None and hold.has_ended(self.now):
            reason = "hold_ended"
        if reason or hold is None:
            self.reject(CaptureRejected, command, reason=reason or "no_hold")
            return
        self.write(
            PointsRedeemed.follow(
                command, redemption_id=hold.hold_id, points=hold.points, allocations=account.current(hold.allocations)
            )
        )

    @handle(Release)
    def release(self, command: Release, account: PointsAccount) -> None:
        hold = account.hold(command.hold_id)
        if hold is not None:
            self.write(ReservationReleased.follow(command, points=hold.points, allocations=account.current(hold.allocations)))

    @handle(ReverseEarn)
    def reverse_earn(self, command: ReverseEarn, account: PointsAccount) -> None:
        lot = account.lot(command.reference)
        reason = account.status_reason(suspended=False)
        if reason is None and (lot is None or lot.reversed):
            reason = "no_earn"
        if reason or lot is None:
            self.reject(ReversalRejected, command, reason=reason or "no_earn")
            return
        held = account.held_from(lot.lot_id)
        debt = lot.points - lot.remaining - sum(item.points for item in held) - lot.expired
        self.write(EarnReversed.follow(command, points=lot.remaining, held=held, debt=debt))

    @handle(Refund)
    def refund(self, command: Refund, account: PointsAccount) -> None:
        redemption = account.redemption(command.redemption_id)
        reason = account.status_reason(suspended=False)
        if reason is None and redemption is None:
            reason = "no_redemption"
        if reason is None and redemption is not None and redemption.refunded:
            reason = "already_refunded"
        if reason or redemption is None:
            self.reject(RefundRejected, command, reason=reason or "no_redemption")
            return
        self.write(self._refund(command, account, redemption))

    @handle(Adjust)
    def adjust(self, command: Adjust, account: PointsAccount) -> None:
        reason = account.status_reason(suspended=False) or _adjustment_reason(command, account)
        allocations: list[Allocation] | None = []
        if reason is None and command.points < 0:
            allocations = account.removable(-command.points, self.now)
            if allocations is None:
                reason = "insufficient_points"
        if reason:
            self.reject(AdjustmentRejected, command, reason=reason)
            return
        expiry_time = time(command.expiry_time) if command.points > 0 else None
        self.write(PointsAdjusted.follow(command, expiry_time=expiry_time, allocations=allocations or []))

    @handle(Expire)
    def expire(self, command: Expire, account: PointsAccount) -> None:
        if account.status is None or account.is_closed():
            return
        now = self.now
        returned = self._end_holds(command, account, now)
        for lot in account.lots:
            points = lot.remaining + returned[lot.lot_id]
            if not lot.reversed and points > 0 and lot.has_expired(now):
                self.write(PointsExpired.follow(command, lot_id=lot.lot_id, points=points))

    @handle(ExtendExpiry)
    def extend_expiry(self, command: ExtendExpiry, account: PointsAccount) -> None:
        now = self.now
        expiry_time = time(command.expiry_time)
        for lot in account.lots:
            has_points = lot.remaining > 0 or bool(account.held_from(lot.lot_id))
            if lot.reversed or not has_points or lot.has_expired(now) or (lot.expiry_time or "") >= expiry_time:
                continue
            self.write(ExpiryExtended.follow(command, lot_id=lot.lot_id, expiry_time=expiry_time))

    @handle(SuspendAccount)
    def suspend(self, command: SuspendAccount, account: PointsAccount) -> None:
        if account.is_open():
            self.write(AccountSuspended.follow(command))

    @handle(ReinstateAccount)
    def reinstate(self, command: ReinstateAccount, account: PointsAccount) -> None:
        if account.is_suspended():
            self.write(AccountReinstated.follow(command))

    @handle(CloseAccount)
    def close(self, command: CloseAccount, account: PointsAccount) -> None:
        if not (account.is_open() or account.is_suspended()):
            return
        self.write(AccountClosed.follow(command))
        if account.balance > 0:
            self.write(PointsForfeited.follow(command, points=account.balance))

    @handle(SendTransfer)
    def send_transfer(self, command: SendTransfer, account: PointsAccount) -> None:
        reason = account.status_reason()
        allocations = None
        if reason is None:
            allocations = account.spendable(command.points, self.now)
            if allocations is None:
                reason = "insufficient_points"
        if reason:
            self.reject(TransferDeclined, command, reason=reason)
            return
        self.write(TransferSent.follow(command, allocations=allocations))

    @handle(ReceiveTransfer)
    def receive_transfer(self, command: ReceiveTransfer, account: PointsAccount) -> None:
        reason = account.status_reason(suspended=False)
        if reason:
            self.reject(TransferRefused, command, reason=reason)
            return
        lots = [allocation(f"{command.transfer_id}/{lot.lot_id}", lot.points, lot.expiry_time) for lot in command.lots]
        self.write(TransferReceived.follow(command, points=sum(lot.points for lot in lots), lots=lots))

    @handle(ReturnTransfer)
    def return_transfer(self, command: ReturnTransfer, account: PointsAccount) -> None:
        lots = [allocation(f"{command.transfer_id}/return/{lot.lot_id}", lot.points, lot.expiry_time) for lot in command.lots]
        points = sum(lot.points for lot in lots)
        self.write(TransferReturned.follow(command, points=points, lots=lots))
        if account.is_closed() and points > 0:
            self.write(PointsForfeited.follow(command, points=points))

    def _end_holds(self, command: Expire, account: PointsAccount, now: str) -> dict[str, int]:
        """Ends each hold whose time is over. Gives the points that go back to each lot."""
        returned: dict[str, int] = defaultdict(int)
        for hold in account.holds:
            if hold.has_ended(now):
                for item in hold.allocations:
                    returned[item.lot_id] += item.points
                allocations = account.current(hold.allocations)
                self.write(HoldEnded.follow(command, hold_id=hold.hold_id, points=hold.points, allocations=allocations))
        return returned

    def _refund(self, command: Refund, account: PointsAccount, redemption: Redemption) -> RedemptionRefunded:
        now = self.now
        debt = account.debt
        debt_paid = 0
        back: list[Allocation] = []
        new_lots: list[Allocation] = []
        for item in redemption.allocations:
            lot = _lot(account, item.lot_id)
            points = item.points
            grace = allocation(f"{item.lot_id}/refund/{redemption.redemption_id}", 0, add_days(now, GRACE_DAYS))
            if lot.reversed:
                pay = min(points, debt)
                debt -= pay
                debt_paid += pay
                points -= pay
                if points > 0:
                    grace.points = points
                    new_lots.append(grace)
            elif lot.has_expired(now):
                grace.points = points
                new_lots.append(grace)
            else:
                back.append(allocation(lot.lot_id, points, lot.expiry_time))
        return RedemptionRefunded.follow(
            command, points=redemption.points, allocations=back, new_lots=new_lots, debt_paid=debt_paid
        )


# The transfer


class PointsTransfer(Entity):
    id = field.string()
    source_id = field.string()
    target_id = field.string()
    points = field.integer(default=0)
    status = field.string()
    reason = field.string()

    def is_started(self) -> bool:
        return bool(self.status == "started")


class TransferProjection(Projection):
    entity_class = PointsTransfer

    @apply(TransferStarted)
    def started(self, transfer: PointsTransfer, started: TransferStarted) -> None:
        transfer.id = started.transfer_id
        transfer.source_id = started.source_id
        transfer.target_id = started.target_id
        transfer.points = started.points
        transfer.status = "started"

    @apply(TransferCompleted)
    def completed(self, transfer: PointsTransfer, _completed: TransferCompleted) -> None:
        transfer.status = "completed"

    @apply(TransferFailed)
    def failed(self, transfer: PointsTransfer, failed: TransferFailed) -> None:
        if transfer.is_started():
            transfer.status = "failed"
            transfer.reason = failed.reason


class TransferHandler(Handler):
    category = "pointsTransfer"
    projection = TransferProjection

    @handle(Transfer)
    def transfer(self, command: Transfer, transfer: PointsTransfer) -> None:
        if transfer.status is not None:
            return
        reason = None
        if command.points <= 0:
            reason = "invalid_points"
        elif command.source_id == command.target_id:
            reason = "same_account"
        if reason:
            self.reject(TransferFailed, command, reason=reason)
            return
        self.write(TransferStarted.follow(command))

    @handle(CompleteTransfer)
    def complete(self, command: CompleteTransfer, transfer: PointsTransfer) -> None:
        if transfer.is_started():
            self.write(TransferCompleted.follow(command))

    @handle(FailTransfer)
    def fail(self, command: FailTransfer, transfer: PointsTransfer) -> None:
        if transfer.is_started():
            self.write(TransferFailed.follow(command))


class TransferProcess(Process):
    """Moves the points of a transfer: from the source, to the target, and back when the target
    refuses them."""

    process_name = "rewards_transfer"
    reads = [Source("pointsTransfer"), Source("pointsAccount", correlation="pointsTransfer")]

    @on(TransferStarted)
    def started(self, started: TransferStarted) -> None:
        self.send_command(SendTransfer(account_id=started.source_id, transfer_id=started.transfer_id, points=started.points))

    @on(TransferSent)
    def sent(self, sent: TransferSent) -> None:
        transfer = self.fetch("pointsTransfer", self.correlation_id)
        self.send_command(ReceiveTransfer(account_id=transfer.target_id, transfer_id=transfer.id, lots=sent.allocations))

    @on(TransferDeclined)
    def declined(self, declined: TransferDeclined) -> None:
        self.send_command(FailTransfer(transfer_id=self.correlation_id, reason=declined.reason))

    @on(TransferReceived)
    def received(self, _received: TransferReceived) -> None:
        self.send_command(CompleteTransfer(transfer_id=self.correlation_id))

    @on(TransferRefused)
    def refused(self, refused: TransferRefused) -> None:
        transfer = self.fetch("pointsTransfer", self.correlation_id)
        self.send_command(ReturnTransfer(account_id=transfer.source_id, transfer_id=transfer.id, lots=refused.lots))
        self.send_command(FailTransfer(transfer_id=transfer.id, reason=refused.reason))


def held_points(event: Any) -> int:
    return event.held_points() if isinstance(event, EarnReversed) else 0
