# Ledger

Event sourcing on the server, in classes, for Ember apps. Ledger is part of the
[Ember Workbench](https://ember-workbench.dev/).

The event sourcing runs on the server: Rails, Django, FastAPI or Node. The Ember app is a client. It runs
commands, reads presenters and views, and waits on Dovetail topics for results.

Status: 0.x, on npm and RubyGems. The API can change before 1.0. The plan is [docs/plan.md](docs/plan.md). The site and the guide are
at https://ember-workbench.dev/ledger/, with a live demo.

## The parts of this repo

| Folder                         | Has                                                                 |
| ------------------------------ | ------------------------------------------------------------------- |
| `conformance/store/`           | The store conformance suite (YAML). A store adapter must pass it.   |
| `conformance/runtime/`         | The runtime conformance suite (YAML), on the account fixture.       |
| `conformance/contract.schema.json` | The JSON Schema of `ledger-contract.json`.                      |
| `ruby/ledger-rails/`           | The Ruby core and the Rails package. This is the reference.         |
| `python/`                      | `ledger-py-core`, `ledger-django` and `ledger-fastapi` (a uv workspace). |
| `packages/`                    | `@ledger-ts/server` and `@ledger-ts/ember`.                         |
| `examples/rewards/`            | The demo: a rewards points registry on Rails, Django and Node, and its Ember app. |
| `skills/ledger-intake/`        | A skill that runs an intake for a new component, then writes its code and tests. |
| `docs/`                        | The plan and the guide pages.                                       |
| `site/`                        | The landing page and the guide. `pnpm site` writes them.            |
| `scripts/`                     | The site build, and a copy of the Workbench footer kit.             |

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

| Document                                                     | Has                                                         |
| ------------------------------------------------------------ | ----------------------------------------------------------- |
| [docs/plan.md](docs/plan.md)                                 | The plan, with each decision and its reason.                |
| [docs/guide.md](docs/guide.md)                               | The first page of the guide: the parts, install, one command. |
| [docs/terms.md](docs/terms.md)                               | The nearest terms in Eventide, Axon, Marten and DDD.        |
| [docs/http.md](docs/http.md)                                 | The HTTP answers of the two modes, and the topics.          |
| [docs/views-and-processes.md](docs/views-and-processes.md)   | The host, views, processes and clocks.                      |
| [docs/sql-table.md](docs/sql-table.md)                       | The table of the SQL adapters, and the category lock.       |
| [docs/testing.md](docs/testing.md)                           | The test kits of each server package.                       |
| [docs/cli.md](docs/cli.md)                                   | The command line, the inspector and the inspect routes.     |
| [docs/scribe-changes.md](docs/scribe-changes.md)             | The changes that Ledger needs in Scribe.                    |

## The site

```sh
pnpm site          # write site/index.html and site/guide/ from site/_src/ and the Markdown
pnpm site:test     # the tests of the build: the pages are current, each local link resolves
pnpm site:demo     # build the demo app into site/demo/ (not in git)
pnpm site:card     # render site/social-card.png from the landing page
```

The guide pages come from `docs/` and the README of each package: change the Markdown, then run
`pnpm site`. The footer comes from the Ember Workbench footer kit in `scripts/workbench-footer/`
(do not edit the copy) and `workbench-footer.json`. `.github/workflows/pages.yml` publishes the
site.

## Licence

MIT. See [LICENSE](LICENSE).
