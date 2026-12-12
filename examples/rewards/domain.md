# The rewards registry: the domain

This file is the specification of the demo domain. The Ruby, Python and Node versions follow it,
and the scenarios in `scenarios/` check it. The domain is an example. It is not part of the
packages.

## Accounts and streams

- One account for each member in each program. The account ID is `<member>+<program>`, for
  example `m1+gold`. The stream is `pointsAccount-m1+gold`. The cardinal ID is the member, so a
  consumer group spreads the members.
- Points are whole numbers.
- A transfer has its own stream: `pointsTransfer-<transferId>`.
- An earn reserves its purchase reference in `earnReference-<reference>`. A purchase reference is
  unique in the app. The first command with a reference owns it, also when the handler rejects
  that command.

## Times

Each time in the data is a string: ISO 8601, UTC, with milliseconds, for example
`2026-07-01T00:00:00.000Z`. The handlers write each time in this form, so a string comparison
gives the order of two times.

**Now** is the time of the command (`time` in a handler, `h.time` in Node). A handler never reads
the wall clock. So a late run and a test give the same result.

## The entity: PointsAccount

| Field         | Has                                                                        |
| ------------- | -------------------------------------------------------------------------- |
| `id`          | The account ID                                                             |
| `program`     | The part of the ID after `+`                                               |
| `status`      | `open`, `suspended` or `closed`. Empty before the account opens.           |
| `balance`     | The points of the lots and of the holds                                    |
| `reserved`    | The points of the holds                                                    |
| `debt`        | Points that a reversal took and that the member did not have               |
| `lots`        | Each lot: see below. A lot stays in the list when it has no points left.   |
| `holds`       | Each open hold: `holdId`, `points`, `endTime`, `allocations`               |
| `redemptions` | Each redemption: `redemptionId`, `points`, `allocations`, `refunded`       |
| `adjustments` | The IDs of the adjustments                                                 |

A **lot**: `lotId`, `points` (of the earn), `remaining`, `expired`, `debtPaid`, `earnedTime`,
`availableTime`, `expiryTime`, `source`, `reversed`.

An **allocation** is a part of a lot: `lotId`, `points`, `expiryTime`.

### Spendable points

A lot is **spendable** at a time `now` when it is not reversed, `remaining > 0`,
`availableTime <= now` and `now < expiryTime`.

The **debit order**: the lot with the first `expiryTime` pays first. For equal expiry times, the
lot with the first `earnedTime` pays first, then the first `lotId`.

To **allocate** `n` points: take points from the spendable lots in the debit order until the
allocations have `n` points. If the spendable lots have less than `n` points, the allocation
fails.

## Commands and events

`accountId` is in each command and event of an account. The table gives the other fields.
`now` is the time of the command.

### points.open_account (direct)

`{ accountId }`

- No status: `AccountOpened { program }`.
- Any status: no events.

### points.earn (async)

`{ accountId, reference, points, source, expiryTime, availableTime? }`. Reservation:
`earnReference`, field `reference`, rejection `EarnRejected`, reason `duplicate_reference`.

- No status: `EarnRejected { reference, reason: not_open }`. Closed: reason `closed`.
- `points <= 0`: reason `invalid_points`.
- Else `PointsEarned { reference, points, debtPaid, earnedTime: now, availableTime, expiryTime,
  source }`. `availableTime` is `now` when the command does not give it. `debtPaid` is
  `min(points, debt)`. The lot ID is the reference. The lot has `points - debtPaid` remaining.
- A suspended account accepts earns.

### points.redeem (direct)

`{ accountId, redemptionId, points }`

- `RedemptionRejected { redemptionId, reason }`, in this order: `not_open`, `closed`,
  `suspended`, `invalid_points` (`points <= 0`), `duplicate_redemption` (the ID is in
  `redemptions`), `insufficient_points` (the allocation fails).
- Else `PointsRedeemed { redemptionId, points, allocations, holdId: null }`.

### points.reserve (direct)

`{ accountId, holdId, points, endTime }`

- `ReservationRejected { holdId, reason }`: `not_open`, `closed`, `suspended`, `invalid_points`,
  `duplicate_hold` (the ID is in `holds` or in `redemptions`), `insufficient_points`.
- Else `PointsReserved { holdId, points, allocations, endTime }`. The points leave their lots
  and stay in the hold. A hold keeps its points when their lot expires.

### points.capture (direct)

`{ accountId, holdId }`

- `CaptureRejected { holdId, reason }`: `not_open`, `closed`, `no_hold` (no open hold with the
  ID), `hold_ended` (`endTime <= now`).
- Else `PointsRedeemed { redemptionId: holdId, points, allocations, holdId }`, with the points
  and the allocations of the hold. A suspended account can capture.

### points.release (direct)

`{ accountId, holdId }`

- No open hold with the ID: no events.
- Else `ReservationReleased { holdId, points, allocations }`. The points go back to their lots.
  A lot that expired during the hold expires at the next run of the expiry clock.

### points.reverse_earn (async)

`{ accountId, reference }`

- `ReversalRejected { reference, reason }`: `not_open`, `closed`, `no_earn` (no lot with the
  reference, or the lot is reversed).
- Else `EarnReversed { reference, points, held, debt }`:
  - `points`: the `remaining` of the lot. The reversal takes them.
  - `held`: `[{ holdId, points }]`, the points of the lot in each hold. The reversal takes them
    from the holds.
  - `debt`: `lot.points - remaining - held - expired`. These are the points of the earn that the
    member used, that paid a debt, or that came back in a new lot. The next earns pay the debt
    first.

### points.refund (async)

`{ accountId, redemptionId }`

- `RefundRejected { redemptionId, reason }`: `not_open`, `closed`, `no_redemption`,
  `already_refunded`.
- Else `RedemptionRefunded { redemptionId, points, allocations, newLots, debtPaid }`. For each
  allocation of the redemption, in order:
  - The lot is reversed: the points pay the debt. The points that are more than the debt go to a
    new lot.
  - The lot expired (`expiryTime <= now`): the points go to a new lot.
  - Else the points go back to the lot (`allocations`).
- A new lot: `lotId` = `<lotId>/refund/<redemptionId>`, `expiryTime` = now + 30 days (the grace
  term), `earnedTime` and `availableTime` = now, `source` = `refund`.

### points.adjust (direct)

`{ accountId, adjustmentId, points, reasonCode, expiryTime? }`

- `AdjustmentRejected { adjustmentId, reason }`: `not_open`, `closed`, `invalid_points`
  (`points == 0`, or `points > 0` with no `expiryTime`), `duplicate_adjustment`,
  `insufficient_points`.
- `points > 0`: `PointsAdjusted { adjustmentId, points, reasonCode, expiryTime, allocations: [] }`.
  A new lot with the ID `adjustmentId` and `source` = `adjustment`.
- `points < 0`: take `-points` from the lots in the debit order. A lot that is not yet available
  can pay. A lot that expired cannot. If the lots have less, the reason is
  `insufficient_points`. Else `PointsAdjusted { ..., allocations }`.
- An adjustment cannot make the balance less than zero. A suspended account can adjust.

### points.expire (async)

`{ accountId }`

- No status, or closed: no events.
- For each hold with `endTime <= now`: `HoldEnded { holdId, points, allocations }`. The points go
  back to their lots.
- Then for each lot that is not reversed, with `remaining > 0` and `expiryTime <= now`:
  `PointsExpired { lotId, points }`.
- A second `points.expire` at the same time writes nothing.

### points.extend_expiry (async)

`{ accountId, expiryTime }`

- For each lot that is not reversed, has points (in `remaining` or in a hold), has not expired
  (`now < lot.expiryTime`) and has `lot.expiryTime < expiryTime`:
  `ExpiryExtended { lotId, expiryTime }`.

### points.suspend_account, points.reinstate_account, points.close_account (direct)

`{ accountId }`

- Suspend: open gives `AccountSuspended`. Else no events.
- Reinstate: suspended gives `AccountReinstated`. Else no events.
- Close: open or suspended gives `AccountClosed`, then `PointsForfeited { points: balance }`
  when the balance is more than zero. The lots and the holds lose their points. Else no events.

### points.transfer (async), the transfer process

`{ transferId, sourceId, targetId, points }`, category `pointsTransfer`.

- `TransferFailed { transferId, reason }` as a rejection: `invalid_points`, `same_account`.
  A transfer that started: no events.
- Else `TransferStarted { transferId, sourceId, targetId, points }`.

The process `rewards_transfer` reads `pointsTransfer`, and `pointsAccount` with the correlation
`pointsTransfer`. Its commands are direct.

| The process gets      | It sends                                                                  |
| --------------------- | ------------------------------------------------------------------------- |
| `TransferStarted`     | `points.send_transfer { accountId: sourceId, transferId, points }`        |
| `TransferSent`        | `points.receive_transfer { accountId: targetId, transferId, lots }`       |
| `TransferDeclined`    | `points.fail_transfer { transferId, reason }`                             |
| `TransferReceived`    | `points.complete_transfer { transferId }`                                 |
| `TransferRefused`     | `points.return_transfer { accountId: sourceId, transferId, lots }`, then `points.fail_transfer` |

- `points.send_transfer`: `TransferDeclined { transferId, reason }` as a rejection: `not_open`,
  `closed`, `suspended`, `insufficient_points`. Else `TransferSent { transferId, points,
  allocations }`.
- `points.receive_transfer`: `TransferRefused { transferId, reason, lots }` as a rejection:
  `not_open`, `closed`. Else `TransferReceived { transferId, points, lots }`. Each lot is new,
  with the ID `<transferId>/<lotId>`, the points and the expiry time of the lot that paid it, and
  `source` = `transfer`. A suspended account accepts a transfer.
- `points.return_transfer`: `TransferReturned { transferId, points, lots }`. The points come back
  as new lots, with the IDs `<transferId>/return/<lotId>` and the expiry times of the lots that
  paid them. If the account is closed, `PointsForfeited { points }` follows.
- `points.complete_transfer` gives `TransferCompleted`, and `points.fail_transfer` gives
  `TransferFailed`, when the transfer has started. Else no events.

## The policies of the demo

A user of the demo is a member (`{ id: "m1" }`) or the admin (`{ id: "admin", admin: true }`).
Over HTTP, the ID of an account comes from the Scribe context `points_account`, not from the
arguments.

| Policy          | Commands                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------- |
| member or admin | `open_account`, `earn`, `redeem`, `reserve`, `capture`, `release`                            |
| admin           | `reverse_earn`, `refund`, `adjust`, `extend_expiry`, `suspend_account`, `reinstate_account`, `close_account`, `transfer` |
| none (internal) | `expire` (the clock), `send_transfer`, `receive_transfer`, `return_transfer`, `complete_transfer`, `fail_transfer` (the process) |

"Member or admin" allows the member of the account in the context. The Scribe catalog asks with
no context: then any user sees the command. A run always has the context, because the account is
a need. A process and a clock send their commands to the runtime, so a policy does not stop them.

In a real app the shop server sends `points.earn`. The demo lets the member send it from the
checkout page.

## The rule of the totals

For each account, after each event:

```
earned + adjusted in + refunded + transfers in + returns
  = redeemed + expired + forfeited + reversed + adjusted out + transfers out + balance
```

`reversed` is the points and the held points of each `EarnReversed`, and the `debtPaid` of each
`PointsEarned` and `RedemptionRefunded`. The balance is not less than zero. The property test
checks this rule.

## Views

| View                    | Mode   | Rows                                                                         |
| ----------------------- | ------ | ---------------------------------------------------------------------------- |
| `rewards_balances`      | inline | One for each account: status, balance, reserved, debt                        |
| `rewards_statement`     | async  | One for each event of a kind below: time, kind, points, reference, balance    |
| `rewards_expiring_lots` | inline | One for each lot with points left, and one for each hold                     |
| `rewards_liability`     | async  | One for each program and month: earned, redeemed, expired, outstanding       |

- The kinds of a statement row, with the event and the field of the reference: `earned`
  (`PointsEarned`, `reference`), `redeemed` (`PointsRedeemed`, `redemptionId`), `reserved`
  (`PointsReserved`, `holdId`), `released` (`ReservationReleased`, `holdId`), `hold_ended`
  (`HoldEnded`, `holdId`), `reversed` (`EarnReversed`, `reference`), `refunded`
  (`RedemptionRefunded`, `redemptionId`), `adjusted` (`PointsAdjusted`, `adjustmentId`),
  `expired` (`PointsExpired`, `lotId`), `forfeited` (`PointsForfeited`, none), `transfer_sent`,
  `transfer_received` and `transfer_returned` (`transferId`). Each event of these kinds makes a
  row, also when its points are 0. The `balance` of a row is the balance after the event.
- A row of `rewards_expiring_lots` for a lot has the expiry time and the points. A row for a hold
  has the end time and the points.
- The time of a statement row is the `commandTime` of the event.
- The points of a statement row are the change of the balance. A hold changes `reserved` only, so
  its points are 0.
- The month of a liability row is the month of the `commandTime`. `earned` has the earns and the
  positive adjustments. `redeemed` has the redemptions less the refunds. `expired` has the
  expired and the forfeited points. `outstanding` is the sum of the balances of the program at
  the end of the month.

The demo keeps the rows in memory and rebuilds the views at start. So the host runs in the
process of the HTTP routes. A row in memory does not roll back with a transaction: after a
version conflict, an inline view can keep a change. A real app keeps the rows in tables of its
database.

## The expiry clock

`rewards_expiry` runs each 5 minutes (300 seconds). It reads `rewards_expiring_lots`, and sends
`points.expire` to each account that has a lot with `expiryTime <= now` or a hold with
`endTime <= now`. The handler decides, so a late run or a second run changes nothing.
