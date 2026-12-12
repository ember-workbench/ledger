# Ledger

Event sourcing on the server, in classes, for Ember apps. Ledger is part of the
[Ember Workbench](https://ember-workbench.dev/).

The event sourcing runs on the server: Rails, Django or Node. The Ember app is a client. It runs
commands, reads presenters and views, and waits on Dovetail topics for results.

Status: 0.x, in development. The plan is [docs/plan.md](docs/plan.md).

## The parts of this repo

| Folder                         | Has                                                                 |
| ------------------------------ | ------------------------------------------------------------------- |
| `conformance/store/`           | The store conformance suite (YAML). A store adapter must pass it.   |
| `conformance/runtime/`         | The runtime conformance suite (YAML), on the account fixture.       |
| `conformance/contract.schema.json` | The JSON Schema of `ledger-contract.json`.                      |
| `ruby/ledger-rails/`           | The Ruby core and the Rails package. This is the reference.         |
| `python/`                      | The Django and FastAPI packages (phase 4).                          |
| `packages/`                    | `@ledger-ts/server` and `@ledger-ts/ember` (phases 3 and 5).        |
| `examples/`                    | The demo: a rewards points registry (phase 11).                     |

## The concepts

- A **command** asks for a change. A **handler** reads an **entity** and writes **events**, or
  rejects the command.
- A **projection** applies events to an entity. The **store** reads an entity from its cache, its
  last **snapshot** and the events after it.
- A **consumer** reads a category of streams in order. It runs handlers, views and processes.
- Each command goes through four idempotence checks: the message ID, the sequence, reservation
  streams for business keys, and the expected version of each write.

## Run the Ruby tests

```sh
cd ruby/ledger-rails
bundle install
bundle exec rake test                                  # memory and SQLite
LEDGER_DATABASE_URL=postgres://localhost/ledger_test bundle exec rake test   # also Postgres
```

## Licence

MIT. See [LICENSE](LICENSE).
