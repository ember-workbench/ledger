# ledger-core

The Python core of [Ledger](../../README.md): commands, events, entities, projections, handlers,
the entity store, the runtime, the consumer and a memory message store.
[ledger-django](../ledger-django/README.md) uses it. It has no dependencies.

Status: 0.x, in development. Python 3.11 or later.

## Use

```python
from ledger_core import MemoryStore, Runtime

runtime = Runtime(MemoryStore(), handlers=[PointsHandler], presenters=[ACCOUNT])
result = runtime.send_command("points.credit", data={"accountId": "a1", "creditId": "r1", "points": 10})
result.status  # "accepted", "rejected", "pending" or "unfinished"
```

`Host(runtime).run()` runs the host: its consumers handle the async commands, finish the direct
commands that a request did not finish, and run the async views and the processes. It also runs
the clocks.

`Host(runtime, group_member=0, group_size=2)` is one member of a consumer group. **A consumer group of
ledger-core 0.1 lost messages:** see
[Upgrade a group of Ledger 0.1](../../docs/views-and-processes.md#upgrade-a-group-of-ledger-01).

## Views, processes and clocks

```python
from ledger_core import Clock, Process, Source, View, apply, on


class Balances(View):
    view_name = "balances"
    reads = ("account",)
    mode = "inline"  # in the transaction of the events. The default is "async": in the host.

    @apply(Deposited)
    def deposited(self, deposited: Deposited) -> None: ...

    @classmethod
    def clear(cls) -> None: ...


class TransferProcess(Process):
    process_name = "transfer"
    reads = [Source("transfer"), Source("account", correlation="transfer")]

    @on(TransferStarted)
    def started(self, started: TransferStarted) -> None:
        self.send_command(Withdraw(account_id=started.source_id, withdrawal_id=started.transfer_id, amount=started.amount))


class ExpiryClock(Clock):
    clock_name = "expiry"
    every = 300

    def tick(self, now: datetime) -> None: ...


runtime = Runtime(store, handlers=[...], views=[Balances], processes=[TransferProcess], clocks=[ExpiryClock])
runtime.rebuild_view("balances")
```

See [docs/views-and-processes.md](../../docs/views-and-processes.md). `to_cloud_event(message,
source)` gives the CloudEvents form of a message.

## Testing

`ledger_core.testing` has `handle`, `project`, `FixedClock`, `controls` and `Harness`. See
[docs/testing.md](../../docs/testing.md).

## Stores

| Store          | Use                                                                 |
| -------------- | ------------------------------------------------------------------- |
| `MemoryStore`  | Tests and demos.                                                    |
| `DjangoStore`  | In `ledger-django`. One SQL table on PostgreSQL, MySQL or SQLite.   |

A new store adapter must pass the store suite. The suites ship in the package. Install the
`conformance` extra (it adds PyYAML) and run them:

```python
from ledger_core.conformance import RuntimeRunner, StoreRunner, account

runner = StoreRunner(MyStore())
for case in runner.cases():
    if runner.supported(case):
        runner.run(case)

runtime_runner = RuntimeRunner(MyStore(), account.runtime, account.AccountProjection)
for case in runtime_runner.cases():
    runtime_runner.run(case)
```

`ledger_core.conformance.account` is the account fixture of the runtime suite
([conformance/runtime/fixture.md](../../conformance/runtime/fixture.md)).
