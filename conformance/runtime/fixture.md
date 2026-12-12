# The account fixture

The runtime suite runs on a small account component. It is the account component of the Eventide
workshop. Each server package has it in its tests, in the idiom of its language. The names of the
messages and the fields of the stored form are the same in each language.

## The entity

`Account`, category `account`, ID field `accountId`. Schema version 1. A snapshot after each 10
events.

| Field        | Type    | Start |
| ------------ | ------- | ----- |
| `id`         | string  | null  |
| `customerId` | string  | null  |
| `balance`    | integer | 0     |
| `status`     | string  | null  (then `open`, then `closed`) |

## The commands

Each command has `accountId`. The default mode is `direct`.

| Type               | Fields                                  | Business key                        |
| ------------------ | --------------------------------------- | ----------------------------------- |
| `account.open`     | `accountId`, `customerId`               |                                     |
| `account.deposit`  | `accountId`, `depositId`, `amount`      | `depositReference-<depositId>`      |
| `account.withdraw` | `accountId`, `withdrawalId`, `amount`   |                                     |
| `account.close`    | `accountId`                             |                                     |
| `account.touch`    | `accountId`                             |                                     |

## The handler

| Command            | Rule                                     | Events                                                 |
| ------------------ | ---------------------------------------- | ------------------------------------------------------ |
| `account.open`     | The account must not be open or closed.  | `AccountOpened`, or `OpenRejected` (`already_open`)    |
| `account.deposit`  | The account must be open.                | `Deposited`, or `DepositRejected` (`not_open`)         |
| `account.withdraw` | The account must be open. The balance must be at least the amount. | `Withdrawn`, or `WithdrawalRejected` (`not_open`, `insufficient_funds`) |
| `account.close`    | The account must be open, with a balance of 0. | `AccountClosed`, or `CloseRejected` (`not_open`, `balance_not_zero`) |
| `account.touch`    | None.                                    | No events. The command is accepted.                    |

A command with a business key that another command used gets a rejection from the runtime. The
event of `account.deposit` is then `DepositRejected` with the reason `duplicate_reference`. The
fixture declares this rejection event on the command.

Each rejection event has the fields of its command and a `reason`.

## The events and the projection

| Event           | Fields                                    | Projection                                  |
| --------------- | ----------------------------------------- | ------------------------------------------- |
| `AccountOpened` | `accountId`, `customerId`                 | Sets `id`, `customerId`, `status = open`    |
| `Deposited`     | `accountId`, `depositId`, `amount`        | `balance += amount`                         |
| `Withdrawn`     | `accountId`, `withdrawalId`, `amount`     | `balance -= amount`                         |
| `AccountClosed` | `accountId`                               | `status = closed`                           |
| Rejections      | the command fields and `reason`           | No change                                   |

`Deposited` has schema version 2. Schema version 1 had the field `value` in place of `amount`. The
fixture has an upcaster from 1 to 2 that renames `value` to `amount`.

## The presenter

`account`: `{ balance, status }`.

## The transfer component

The process cases use a second component. `Transfer`, category `transfer`, ID field `transferId`.

| Field      | Type    | Start |
| ---------- | ------- | ----- |
| `id`       | string  | null  |
| `sourceId` | string  | null  |
| `targetId` | string  | null  |
| `amount`   | integer | 0     |
| `status`   | string  | null  (then `started`, then `completed` or `failed`) |
| `reason`   | string  | null  |

| Command             | Fields                                         | Rule                         | Events                         |
| ------------------- | ---------------------------------------------- | ---------------------------- | ------------------------------ |
| `transfer.start`    | `transferId`, `sourceId`, `targetId`, `amount` | The transfer must not exist. | `TransferStarted`, or none     |
| `transfer.complete` | `transferId`                                   | The status must be `started`. | `TransferCompleted`, or none  |
| `transfer.fail`     | `transferId`, `reason`                         | The status must be `started`. | `TransferFailed`, or none     |

`TransferStarted` has the fields of its command and sets each field and `status = started`.
`TransferCompleted` (`transferId`) sets `status = completed`. `TransferFailed` (`transferId`,
`reason`) sets `status = failed` and `reason`.

## The views

Each view has a read by account ID. A read gives the row with `exists: true`, or
`{ exists: false }`. Each row keeps `version`: the position of the last event that the view
applied to it. A view ignores an event at or before that position.

`account_balances` is an inline view of `account`. Its row: `balance`, `status`, `version`.

| Event           | Change                                |
| --------------- | ------------------------------------- |
| `AccountOpened` | Makes the row: `balance = 0`, `status = open` |
| `Deposited`     | `balance += amount`                   |
| `Withdrawn`     | `balance -= amount`                   |
| `AccountClosed` | `status = closed`                     |

The view fails on a `Deposited` event with the amount 13. The suite uses this to check that a
failing inline view writes no events.

`account_activity` is an async view of `account`. Its row: `deposits`, `withdrawals`,
`version`. `Deposited` adds 1 to `deposits` and `Withdrawn` adds 1 to `withdrawals`. The view
makes the row when it is missing.

The runtime of each case starts with empty views.

## The process

`transfer` reads `transfer`, and `account` with the correlation `transfer`.

| Event                                    | Commands                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| `TransferStarted`                        | `account.withdraw` from `sourceId`: `withdrawalId = transferId`, `amount` |
| `Withdrawn`                              | `account.deposit` to the `targetId` of the transfer: `depositId = transferId`, `amount` |
| `WithdrawalRejected`                     | `transfer.fail` with the reason of the rejection                         |
| `Deposited` with `depositId = transferId` | `transfer.complete`                                                     |
| `DepositRejected` with `depositId = transferId` | `account.deposit` to `sourceId` with `depositId = <transferId>+refund`, then `transfer.fail` with the reason |

The transfer ID is the ID of the correlation stream of the event.

## The clock

`touch` runs each 60 seconds. It sends `account.touch` to each account with the status `open` in
`account_balances`. The key of each command is `account.touch/<accountId>`.
