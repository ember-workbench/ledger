# The rewards registry

The example domain of the demo site: points accounts with earns, redemptions, holds, reversals,
refunds, adjustments, transfers and expiry. It is an example. It is not part of the packages.

- [domain.md](domain.md) is the specification: the streams, the commands, the events, the rule of
  the totals, the views and the expiry clock.
- [scenarios/](scenarios) has the scenarios in YAML. They use the operations of the runtime suite
  (`conformance/runtime`), and each version runs the same files. Each case starts at
  2026-01-01T00:00:00Z.

| Folder    | Language | Package             |
| --------- | -------- | ------------------- |
| `rails/`  | Ruby     | `ledger-rails`      |
| `django/` | Python   | `ledger-core`       |
| `node/`   | Node     | `@ledger-ts/server` |

Each version has the same parts:

- the messages, the `PointsAccount` entity, its projection and its handler,
- the `PointsTransfer` entity, its handler and the `rewards_transfer` process,
- the four views, with their rows in memory,
- the `rewards_expiry` clock and the `points_account` presenter,
- a test for each scenario, and a property test.

## The property test

The property test sends 60 random commands to one account, with random steps of the clock. After
each command it checks:

- the rule of the totals, and that the balance and the debt are not less than zero,
- that the lots and the holds have the points of the balance,
- that the entity from the snapshots equals the entity from the full stream,
- that the views agree with the entity.

`LEDGER_PROPERTY_RUNS=<n>` sets the count of sequences (25 by default).
`LEDGER_PROPERTY_SEED=<n>` runs one sequence again: the message of a failure gives the seed.

## Run the tests

The tests use the memory store, so they need no database.

```sh
# Ruby
cd examples/rewards/rails
bundle install
bundle exec rake test

# Python
cd examples/rewards/django
uv run pytest

# Node (from the root of the repository)
pnpm install
pnpm --filter rewards-demo-node test
```
