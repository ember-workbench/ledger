# Views, processes and clocks

This page tells how Ledger reads its events after the write. The examples are in Ruby. Each
package README has the same example in its language.

## The host

The host runs the consumers and the clocks of a runtime, in a process of its own:

| Server  | Start the host                                     |
| ------- | -------------------------------------------------- |
| Rails   | `bin/rails ledger:consume`                         |
| Django  | `python manage.py ledger_consume`                  |
| FastAPI | `ledger-fastapi consume myapp.ledger:ledger`       |
| Node    | `new Host(runtime).run()`                          |

The host has these consumers:

- One consumer on the command streams of each handler category. In async mode it handles the
  commands. In direct mode it finishes the commands that a request did not finish.
- One consumer for each async view and each category that the view reads.
- One consumer for each process and each category that the process reads.

Each consumer keeps its position in the stream `<category>:position-<name>`. It writes its
position after each 100 messages and at the end of each read. After a restart, a consumer can
get up to 100 messages again. Views and processes must accept a message two times.

## Views

A view is a table of the app. Events change its rows.

```ruby
class Balances < Ledger::View
  view_name :balances
  reads :account
  mode :inline

  def self.clear = Balance.delete_all

  apply AccountOpened do |opened|
    Balance.find_or_create_by!(account_id: opened.account_id) { |row| row.assign_attributes(balance: 0, version: 0) }
  end

  apply Deposited do |deposited|
    row = Balance.find_by!(account_id: deposited.account_id)
    next if row.version >= deposited.position

    row.update!(balance: row.balance + deposited.amount, version: deposited.position)
  end
end
```

- **Inline** views write in the transaction of the events. When the view fails, no event is
  written, and the command fails. The message store must have transactions. In Node, write
  the rows with `context.transaction.db`, the transaction of the adapter. In FastAPI, write
  them with the bound session of the store.
- **Async** views (the default) write in a consumer of the host. The view is late by the time
  of one read of the host.
- Keep the position of the last event of each stream in the row, and ignore an event at or
  before it. Then a view that gets an event two times does not change.
- An inline view gets the events before the commit. They have a stream name and a position,
  but no global position.

### Rebuild

A rebuild clears the view, and applies each event of its categories again, in order. For an
async view, the position of its consumer moves to the last event, so the host goes on from
there. The rebuild runs in one transaction when the message store has transactions.

| Server  | Rebuild a view                                     |
| ------- | -------------------------------------------------- |
| Rails   | `bin/rails "ledger:rebuild[balances]"`             |
| Django  | `python manage.py ledger_rebuild balances`         |
| FastAPI | `ledger-fastapi rebuild myapp.ledger:ledger balances` |
| Node    | `await runtime.rebuildView('balances')`            |

Run a rebuild when no command is handled. Events that a transaction commits during the
rebuild can be missing from the view.

To give a view each event again with no clear, rewind its consumer: `host.rewind("balances")`.

## Processes

A process is a handler of events that sends commands. Its state is an entity with its own
stream, for example `transfer-<id>`, that its own commands change.

```ruby
class TransferProcess < Ledger::Process
  process_name :transfer
  reads :transfer
  reads :account, correlation: :transfer

  on TransferStarted do |started|
    send_command Withdraw.new(account_id: started.source_id, withdrawal_id: started.transfer_id,
                              amount: started.amount)
  end

  on Withdrawn do |withdrawn|
    transfer = fetch(:transfer, correlation_id)
    send_command Deposit.new(account_id: transfer.target_id, deposit_id: transfer.id, amount: withdrawn.amount)
  end
end
```

- `reads :account, correlation: :transfer` reads only the events of `account` with a
  `correlationStreamName` in the category `transfer`.
- `send_command` gives the command the causation of the event, and a correlation stream: by
  default the correlation of the event, or the stream of the event. So the events of the
  command carry the correlation too, and the process gets them.
- Each command gets a deterministic ID: a version 5 UUID of the process name, the event ID and a
  key. The default key is the index of the command in the block. When the process gets an event
  again, it sends the same IDs, and the runtime replays the first results (idempotence check 1).
- `fetch(category, id)` reads an entity. `correlation_id` is the ID of the correlation stream.
- The commands of a process copy the `commandTime` of the event, so they have the time of the
  first command, not the time of the process run.

## Clocks

A clock is a process that the host runs one time in each interval.

```ruby
class ExpiryClock < Ledger::Clock
  clock_name :expiry
  every 300

  def tick(now)
    ExpiringLot.where("expires_at <= ?", now).distinct.pluck(:account_id).each do |id|
      send_command Expire.new(account_id: id)
    end
  end
end
```

- The intervals start at the Unix epoch. `now` is the start of the interval.
- Each command gets a deterministic ID from the clock name, the interval and a key. The default
  key is the command type and the entity ID. So a late run, or two hosts in the same interval,
  send the same IDs, and the runtime replays them.
- Each command gets the start of the interval as its `commandTime`. The handler reads it as
  `time`, and decides with it. So a late run decides as if it ran at the start of its interval.
- The handler decides. The clock only tells the handler which entities to look at.

## The CloudEvents form

`Ledger::CloudEvents.from(message, source:)`, `to_cloud_event(message, source)` in Python and
`toCloudEvent(message, { source })` in Node give a message in the form of CloudEvents 1.0. See
[conformance/README.md](../conformance/README.md#the-cloudevents-form).
