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
| `django/` | Python   | `ledger-py-core`       |
| `node/`   | Node     | `@ledger-ts/server` |
| `app/`    | Ember    | `@ledger-ts/ember`  |

The Ember app ([app/README.md](app/README.md)) is the client of the demo. It can use each server.

Each version has the same parts:

- the messages, the `PointsAccount` entity, its projection and its handler,
- the `PointsTransfer` entity, its handler and the `rewards_transfer` process,
- the four views, with their rows in memory,
- the `rewards_expiry` clock and the `points_account` presenter,
- the policies of the commands (see [domain.md](domain.md)),
- an HTTP server (see below),
- a test for each scenario, a property test, and a test of the HTTP routes.

## The property test

The property test sends 60 random commands to one account, with random steps of the clock. After
each command it checks:

- the rule of the totals, and that the balance and the debt are not less than zero,
- that the lots and the holds have the points of the balance,
- that the entity from the snapshots equals the entity from the full stream,
- that the views agree with the entity.

`LEDGER_PROPERTY_RUNS=<n>` sets the count of sequences (25 by default).
`LEDGER_PROPERTY_SEED=<n>` runs one sequence again: the message of a failure gives the seed.

## The demo servers

Each version has an HTTP server with the same routes. The Ember demo app can use each of them.

| Route                                           | Does                                                                  |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| `POST /scribe/command-runs`                     | Runs a command (Scribe). The account is the context `points_account`. |
| `GET /scribe/commands`                          | The commands that the user can send                                   |
| `GET /ledger/commands/:id`                      | The result of a command                                               |
| `GET /ledger/presenters/points_account/:id`     | The wallet of an account                                              |
| `GET /ledger/inspect/...`                       | The inspector (admin)                                                 |
| `GET /rewards/views/:name/:id`                  | A row of a view. `rewards_liability` takes a program (admin).         |
| `GET /rewards/accounts`                         | The rows of `rewards_balances` (admin)                                |
| `GET /rewards/clock`                            | The time of the demo                                                  |
| `POST /rewards/clock` with `{ "days": n }`      | Moves the time of the demo, then runs the clocks (admin)              |

- The user is the `X-Demo-User` header: `admin`, or the ID of a member such as `ada`. The demo
  has no sign-in. Do not put a demo server on a public network.
- Each answer has CORS headers, because the demo app runs on another origin.
- The host runs in the process of the server, because the views keep their rows in memory.
- The servers do not publish to Dovetail. The client reads the result of an async command again
  until it is done.
- Through Scribe 1.0, an async command answers `201` with the status `pending`. The `202` answer
  waits for the Scribe changes in [docs/scribe-changes.md](../../docs/scribe-changes.md).

| Server | Start                                                                  | Store                                       |
| ------ | ---------------------------------------------------------------------- | ------------------------------------------- |
| Rails  | `cd rails && bundle exec rackup -p 3000`                               | SQLite, `rails/tmp/demo.sqlite3`            |
| Django | `cd django && uv run python manage.py demo_server 8000`                | SQLite, `django/tmp/demo.sqlite3`           |
| Node   | `pnpm --filter rewards-demo-node start` (port 4000, `PORT` changes it) | Memory: a restart starts with no accounts   |

## Run the tests

The tests of the domain use the memory store. The tests of the Rails and Django servers use a
SQLite file in a temporary folder.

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

# The app in Chromium, with the server in the page and the Node server
pnpm --filter rewards-demo-app e2e
```

To run the end-to-end test of the app on the Rails and Django servers too, start them on ports
3000 and 8000, then run `LEDGER_E2E_SERVERS=node,rails,django pnpm --filter rewards-demo-app e2e`.
