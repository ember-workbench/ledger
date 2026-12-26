# ledger-fastapi

The FastAPI package of [Ledger](../../README.md): event sourcing on the server, in classes, for
Ember apps. Commands run through [Scribe](https://pypi.org/project/scribe-fastapi/). The core is
[ledger-py-core](../ledger-core/README.md). The store is one SQL table, through SQLAlchemy.

Status: 0.x, in development.

## Install

```sh
pip install ledger-fastapi
```

```python
from fastapi import FastAPI
from scribe_fastapi import Scribe
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from ledger_fastapi import Ledger, create_tables

engine = create_engine("postgresql+psycopg://...")
SessionLocal = sessionmaker(engine)
create_tables(engine)  # or add ledger_tables().metadata to your Alembic migrations

ledger = Ledger(
    session_factory=SessionLocal,
    handlers=[PointsHandler],
    presenters=[ACCOUNT],
    get_user=current_user,  # the FastAPI dependency of the user
    publisher=PUBLISHER,  # without a publisher: no topics
)
scribe = Scribe(session_factory=SessionLocal, get_user=current_user)
ledger.register(scribe)

app = FastAPI()
scribe.mount(app, prefix="/scribe")
ledger.mount(app, prefix="/ledger")
```

The table is `ledger_messages` (see [docs/sql-table.md](../../docs/sql-table.md)). A Rails app, a
Django app and a Node worker can use the same table.

On SQLite, call `immediate_transactions(engine)`. Then a write starts with `BEGIN IMMEDIATE`, two
writers do not get the error "database is locked", and savepoints work.

Run the host in its own process: `ledger-fastapi consume myapp.main:ledger`. Its consumers handle
the async commands, finish the direct commands that a request did not finish, and run the async
views and the processes. It also runs the clocks.

`Ledger(..., views=[...], processes=[...], clocks=[...])` adds views, processes and clocks. An
inline view writes in the transaction of the events: use `ledger.store.bound_session` in the view
to get the session of that transaction. See
[docs/views-and-processes.md](../../docs/views-and-processes.md).

The classes are the classes of `ledger-py-core`. The [ledger-django README](../ledger-django/README.md)
has an example.

## Transactions

A Scribe command writes its events in the session of the Scribe run. The events and the run commit
together. The topics go out after the commit, and a rollback drops them.

The routes are async. The core is sync: the routes run it in the thread pool, as Scribe does.

## Topics

There is no Python package for Dovetail. `DovetailPublisher` from `ledger-py-core` gives each topic
message, as a JSON:API document, to a function that you supply. Add `ledger.authorize_topic` to
the `authorize` hook of the Dovetail server. It gives `None` for a room that is not a Ledger topic.

## Command line

| Command                                                   | Does                                       |
| --------------------------------------------------------- | ------------------------------------------ |
| `ledger-fastapi consume <module:ledger>`                  | Runs the host. `--once` reads one time. `--group-member` and `--group-size` make a consumer group. |
| `ledger-fastapi contract <module:ledger> --output <path>` | Writes `ledger-contract.json` for `ledger-ember-types`. |
| `ledger-fastapi rebuild <module:ledger> <view>`          | Clears the view, applies each event again and moves the consumer of the view to the end. |
| `ledger-fastapi streams <module:ledger> <category>`      | Lists the streams of a category.           |
| `ledger-fastapi read <module:ledger> <name>`             | Prints the messages of a stream, or of a category, as JSON lines. |
| `ledger-fastapi replay <module:ledger> <stream>`         | Prints the entity after each message of a stream. |
| `ledger-fastapi rewind <module:ledger> <name>`           | Moves the consumers with the name back to the start: each member of a consumer group. Stop each host first. `--group-member` and `--group-size` move only that member. |
| `ledger-fastapi snapshots-drop <module:ledger> <category> [id]` | Makes the store ignore the snapshots of a category, or of one entity. |
| `ledger-fastapi conformance <module:ledger> --yes`       | Runs the store suite on the database. Use a test database. |

`Ledger(..., inspect_allowed=lambda user: ...)` opens the inspect routes to the users that the
policy allows. The default allows no user. See [docs/cli.md](../../docs/cli.md).

**A consumer group of ledger-fastapi 0.1 lost messages:** see
[Upgrade a group of Ledger 0.1](../../docs/views-and-processes.md#upgrade-a-group-of-ledger-01).

## Tests

```sh
cd python
uv sync --all-packages
uv run pytest ledger-fastapi/tests
```

SQLite always runs. Set `LEDGER_DATABASE_URL` (PostgreSQL) and `LEDGER_MYSQL_URL` (MySQL) to run
the suites on those databases too.
