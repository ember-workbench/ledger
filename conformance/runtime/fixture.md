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
