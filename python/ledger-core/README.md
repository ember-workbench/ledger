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
result.status        # "accepted", "rejected", "pending" or "unfinished"
```

`Host(runtime).run()` runs the consumers of the command streams. They handle the async commands,
and finish the direct commands that a request did not finish.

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
