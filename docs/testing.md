# Testing an app

Each server package has a testing kit: `ledger/testing` in Ruby, `ledger_core.testing` in
Python and `@ledger-ts/server/testing` in Node. It has the same parts in each language.

| Part             | Does                                                                          |
| ---------------- | ----------------------------------------------------------------------------- |
| `handle`         | Given events, when a command: runs one handler on the entity of the events. No message store, no idempotence checks. Gives the events, the status, the reason and the entity after the events. `time` sets the time of the command. |
| `project`        | Applies events, or their stored form, to a new entity. Upcasters run.        |
| `FixedClock`     | A clock substitute. Give it to the runtime, and move it with `advance` or `set`. |
| `controls`       | Example data that is the same in each run: `id(name)`, `time(offset)`, `message_data(...)`. |
| `Harness`        | Given/when/then on a runtime with a memory store, a memory publisher and a fixed clock. `given` writes events to a stream, `when` sends a command, `settle` runs the host until it reads no message. |

```ruby
require "ledger/testing"

result = Ledger::Testing.handle(AccountHandler, Deposit.new(account_id: "1", deposit_id: "d", amount: 5),
                                given: [AccountOpened.new(account_id: "1", customer_id: "c")])
assert_equal ["Deposited"], result.types
assert_equal 5, result.entity.balance

# A handler that decides with the time of the command
result = Ledger::Testing.handle(RewardsHandler, Expire.new(account_id: "1"), given: earned, time: "2026-06-01T00:00:00Z")
```

```python
from ledger_core.testing import Harness

harness = Harness(handlers=[AccountHandler, TransferHandler], processes=[TransferProcess])
harness.given("account-a", AccountOpened(account_id="a", customer_id="c"))
harness.when(StartTransfer(transfer_id="t", source_id="a", target_id="b", amount=20))
harness.settle()
assert harness.types("transfer-t") == ["TransferStarted", "ledger.handled", "TransferFailed", "ledger.handled"]
```

## The property tests

Each server package has a property test on the account fixture of the runtime suite. It sends
random sequences of commands, in direct and async mode, with second sends of the same IDs. After
each sequence:

- the entity from the snapshots equals the entity from the full stream,
- the entity and each result equal a model of the rules,
- a second send of each command writes nothing and gives the first result.

`LEDGER_PROPERTY_RUNS=<n>` sets the count of sequences (25 by default).
`LEDGER_PROPERTY_SEED=<n>` runs one sequence again.
