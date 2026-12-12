# Ledger

Event sourcing on the server, in classes, for Ember apps. Ledger is part of the
[Ember Workbench](https://ember-workbench.dev/).

The event sourcing runs on the server: Rails, Django, FastAPI or Node. The Ember app is a client. It runs
commands, reads presenters and views, and waits on Dovetail topics for results.

Status: 0.x, in development. The plan is [docs/plan.md](docs/plan.md).

## The parts of this repo

| Folder                         | Has                                                                 |
| ------------------------------ | ------------------------------------------------------------------- |
| `conformance/store/`           | The store conformance suite (YAML). A store adapter must pass it.   |
| `conformance/runtime/`         | The runtime conformance suite (YAML), on the account fixture.       |
| `conformance/contract.schema.json` | The JSON Schema of `ledger-contract.json`.                      |
| `ruby/ledger-rails/`           | The Ruby core and the Rails package. This is the reference.         |
| `python/`                      | `ledger-core`, `ledger-django` and `ledger-fastapi` (a uv workspace). |
| `packages/`                    | `@ledger-ts/server` and `@ledger-ts/ember` (phases 3 and 5).        |
| `examples/`                    | The demo: a rewards points registry (phase 11).                     |
| `skills/ledger-intake/`        | A skill that runs an intake for a new component, then writes its code and tests. |
| `docs/`                        | The plan, the HTTP answers, the SQL table, views and processes, testing, and the Scribe changes. |

## The concepts

- A **command** asks for a change. A **handler** reads an **entity** and writes **events**, or
  rejects the command.
- A **projection** applies events to an entity. The **store** reads an entity from its cache, its
  last **snapshot** and the events after it.
- A **consumer** reads a category of streams in order. It runs handlers, views and processes.
- A **view** is a table of the app that events change, in the transaction of the events or in a
  consumer. A **process** handles events and sends commands. A **clock** sends commands one time
  in each interval. The **host** runs the consumers and the clocks. See
  [docs/views-and-processes.md](docs/views-and-processes.md).
- Each command goes through four idempotence checks: the message ID, the command position (a
  `ledger.handled` marker in the entity stream), reservation streams for business keys, and the
  expected version of each write.

## Run the Ruby tests

```sh
cd ruby/ledger-rails
bundle install
bundle exec rake test       # memory, SQLite and the Rails tests

# Also PostgreSQL and MySQL:
LEDGER_DATABASE_URL=postgres://postgres:postgres@localhost:5432/ledger_test \
LEDGER_MYSQL_URL=trilogy://ledger:ledger@127.0.0.1:3306/ledger_test \
  bundle exec rake test
```

## Run the Python tests

```sh
cd python
uv sync --all-packages
uv run pytest               # memory, SQLite, Django and FastAPI

# Also PostgreSQL and MySQL (Django 6.1 needs MySQL 8.4 or later):
LEDGER_DATABASE_URL=postgres://postgres:postgres@localhost:5432/ledger_test \
LEDGER_MYSQL_URL=mysql://ledger:ledger@127.0.0.1:3306/ledger_test \
  uv run pytest
```

## Run the Node tests

```sh
pnpm install
pnpm test                   # memory and SQLite, and the Ember client

# Also PostgreSQL and MySQL:
LEDGER_DATABASE_URL=postgres://postgres:postgres@localhost:5432/ledger_test \
LEDGER_MYSQL_URL=mysql://ledger:ledger@127.0.0.1:3306/ledger_test \
  pnpm test
```

## The documents

| Document                                   | Has                                                       |
| ------------------------------------------ | --------------------------------------------------------- |
| [docs/plan.md](docs/plan.md)               | The plan.                                                 |
| [docs/http.md](docs/http.md)               | The HTTP answers of the two modes, and the topics.        |
| [docs/sql-table.md](docs/sql-table.md)     | The table of the SQL adapters, and the category lock.     |
| [docs/scribe-changes.md](docs/scribe-changes.md) | The changes that Ledger needs in Scribe.            |

## Licence

MIT. See [LICENSE](LICENSE).
