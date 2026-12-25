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

## Consumer groups

Two or more hosts can share the work as a **consumer group**. Each host is one member, from 0. All
messages of one stream go to the same member, so their order stays correct.

| Server  | Start member 0 of a group of 2                                             |
| ------- | -------------------------------------------------------------------------- |
| Rails   | `bin/rails runner 'Ledger::Rails::Host.new(group_member: 0, group_size: 2).run'` |
| Django  | `python manage.py ledger_consume --group-member 0 --group-size 2`          |
| FastAPI | `ledger-fastapi consume myapp.ledger:ledger --group-member 0 --group-size 2` |
| Node    | `npx ledger-ts host ./dist/ledger.js --group-member 0 --group-size 2`      |

Run one host for each member. The messages of a member with no host wait for it.

Give each host the member and the size. The members count from 0: a group of 2 has the members 0
and 1. A host does not start with a different number, or with only one of the two options. It gives
a `ConfigurationError`, because no host handles the messages of a member that is missing.

Each member keeps its position in its own stream, `<category>:position-<name>+<member>of<size>`, for
example `account:command+position-host+0of2`. A group of one is a consumer with no group: it uses
`<category>:position-<name>`. [The rules](../conformance/README.md#the-positions-of-a-consumer) are
the same in each language, so a Rails host and a Node host can be members of one group.

`streams account:command+position` lists the streams of the positions. The last message of a stream
has the position. The stream of a member that has no messages to handle does not change.

Each start of a group writes one line to the log for each consumer, for example `the group of 2 starts
after position 200 of account:command+position-host`. The members can get the messages after that
position again.

### Change the size of a group

1. Stop each host.
2. Start the hosts with the new size.

The new members start at the lowest position of the old members. So no message is lost, but a member
can get messages again. The runtime skips a command that is handled. The same rule applies when you
change from one host to a group, or from a group to one host. If there was a group of the same size
before the one host, the members can start at the positions of that time, and read more messages again.

You can also start the new hosts before you stop the old hosts. No message is lost. Then do one more
step:

- **When the last old host is stopped, restart one new host.** The group then writes a new start. If
  you do not, the next restart of a host gives the group each message again since the old host
  stopped. The runtime skips the commands, but each async view and each process does its work again.

While the old and the new hosts run, two hosts can handle the same message at the same time. Two hosts
with the same member number, as in a rolling deploy, do this too. The runtime handles a command one
time only. A view must lock its row before it compares the version, or a late write can put back an
old row. If a view does not do this, stop the old hosts first, or rebuild the view after the deploy.

### Upgrade a group of Ledger 0.1

**In Ledger 0.1, a consumer group lost messages.** The members wrote their positions to one stream,
so a member started after the position of a different member. Commands stayed `pending`, and async
views and processes did not get all their events. A host with no group did not have this defect.

After the upgrade, the group starts at the last position in that stream, and writes a warning to the
log for each consumer. It does **not** handle the messages that it lost before: old commands do not
run again without your decision.

Before the deploy, look at the options of each host. Ledger 0.1 accepted a member number that the
group does not have, for example the members 1 and 2 of a group of 2, and it did not handle the
messages of member 0. A host of the new version does not start with such a number, or with only one of
the two options. If a number was wrong, correct it, and then do each step below.

To find and handle the lost messages:

1. Stop each host of the group. Deploy the new version. Start the hosts. A rolling deploy is
   possible, but an old host loses messages until it stops. After a rolling deploy, when the last old
   host is stopped, restart one new host. The group then writes a new start. If you do not, the next
   restart of a host gives the group each message again since the old host stopped.
2. When the last old host is stopped, find the commands with no result:

   ```sql
   SELECT c.global_position, c.time, c.stream_name, c.type, c.message_id
   FROM ledger_messages c
   WHERE c.category LIKE '%:command'
     AND NOT EXISTS (
       SELECT 1 FROM ledger_messages h
       WHERE h.causation_id = c.message_id AND h.type = 'ledger.handled'
     )
   ORDER BY c.global_position;
   ```

   A command that a host did not read yet is in the result too, and a command with no handler.
3. Read the list. A rewind runs each of these commands now, with its old `commandTime`. The next
   command of the same entity also runs them first, with no rewind. If a command must not run, change
   its handler to reject it, for example by its `time`.
4. Stop the hosts, rewind the command consumers, and start the hosts. The runtime skips the commands
   that are handled.
5. Rebuild each async view. A rebuild also corrects the rows that missed an event.
6. Rewind each process. It sends the same command IDs again, so the runtime runs only the commands
   that it did not get before.

| Server  | Rewind the command consumers                  |
| ------- | --------------------------------------------- |
| Rails   | `bin/rails "ledger:rewind[host]"`             |
| Django  | `python manage.py ledger_rewind host`         |
| FastAPI | `ledger-fastapi rewind myapp.ledger:ledger host` |
| Node    | `npx ledger-ts rewind ./dist/ledger.js host`  |

If your hosts have a `--name`, call `rewind` on a host with that name in a console, for example
`Host(runtime, name="orders").rewind("orders")`.

You can go back to Ledger 0.1. A group of 0.1 then goes on from the last position in the shared stream.
That is the start of the group, and it can be before the first message of the category. So the group
gets each message after it again. The runtime skips the commands that are handled. The group also loses
messages again, as before. A host with no group goes on from its last position.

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
there. In a consumer group, each member moves. The rebuild runs in one transaction when the message store has transactions.

| Server  | Rebuild a view                                     |
| ------- | -------------------------------------------------- |
| Rails   | `bin/rails "ledger:rebuild[balances]"`             |
| Django  | `python manage.py ledger_rebuild balances`         |
| FastAPI | `ledger-fastapi rebuild myapp.ledger:ledger balances` |
| Node    | `await runtime.rebuildView('balances')`            |

Run a rebuild when no command is handled. Events that a transaction commits during the
rebuild can be missing from the view.

To give a view each event again with no clear, rewind its consumer: `host.rewind("balances")`. A
host with no group moves each member of a group. A host that is a member moves only itself.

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
