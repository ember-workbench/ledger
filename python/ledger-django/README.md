# ledger-django

The Django app of [Ledger](../../README.md): event sourcing on the server, in classes, for Ember
apps. Commands run through [Scribe](https://pypi.org/project/scribe-django/). The core is
[ledger-py-core](../ledger-core/README.md).

Status: 0.x, in development. Django 5.2 or later.

## Install

```sh
pip install ledger-django
```

```python
# settings.py
INSTALLED_APPS = [..., "scribe_django", "ledger_django"]

LEDGER = {
    "HANDLERS": ["points.ledger.PointsHandler"],
    "PRESENTERS": ["points.ledger.ACCOUNT"],
    "PUBLISHER": "points.topics.PUBLISHER",  # without a publisher: no topics
}

# urls.py
urlpatterns = [
    path("scribe/", include("scribe_django.urls")),
    path("ledger/", include("ledger_django.urls")),
]
```

Run `python manage.py migrate`. The migration makes the table `ledger_messages` (see
[docs/sql-table.md](../../docs/sql-table.md)). A Rails app and a Node worker can use the same
table.

On SQLite, set `"OPTIONS": {"transaction_mode": "IMMEDIATE"}` on the database. Then a write
starts with `BEGIN IMMEDIATE`, and two writers do not get the error "database is locked".

Run the consumers in their own process: `python manage.py ledger_consume`. They handle the async
commands, and finish the direct commands that a request did not finish.

## Classes

```python
from ledger_core import Command, Entity, Event, Handler, Presenter, Projection, Reservation, apply, field, handle


class Account(Entity):
    snapshot_every = 100
    balance = field.integer(default=0)
    status = field.string()


class Credited(Event):
    type = "points.credited"
    account_id = field.string(required=True)
    credit_id = field.string(required=True)
    points = field.integer(required=True)


class Credit(Command):
    type = "points.credit"  # also the Scribe ID
    title = "Credit points"
    id_field = "account_id"
    entity_from = "points_account"  # the ID comes from the Scribe context
    reserve = Reservation("credit_reference", "credit_id", CreditRejected)
    account_id = field.string(required=True)
    credit_id = field.string(required=True)
    points = field.integer(required=True)

    @staticmethod
    def allowed(user: User, context: dict[str, str]) -> bool:
        return user.owns(context["points_account"])


class PointsProjection(Projection):
    entity_class = Account

    @apply(Credited)
    def credited(self, account: Account, credited: Credited) -> None:
        account.balance += credited.points


class PointsHandler(Handler):
    category = "points"
    projection = PointsProjection

    @handle(Credit)
    def credit(self, command: Credit, account: Account) -> None:
        if account.status != "open":
            self.reject(CreditRejected, command, reason="not_open")
            return
        self.write(Credited.follow(command))


ACCOUNT = Presenter(
    "points_account",
    category="points",
    fields={"balance": "integer"},
    allowed=lambda user, id: user.owns(id),
    present=lambda account, at: {"balance": account.balance},
)
```

The app makes a Scribe command for each command of the handlers. Its arguments schema comes from
the fields. See [docs/http.md](../../docs/http.md) for the answers and the topics.

## Topics

There is no Python package for Dovetail. `DovetailPublisher` gives each topic message, as a
JSON:API document, to a function that you supply. The function sends it to your Dovetail server:

```python
from ledger_core import DovetailPublisher

PUBLISHER = DovetailPublisher(lambda room, document: dovetail_client.publish(room, document))
```

The app publishes after the transaction of the write commits. Add `ledger_django.authorize_topic`
to the `authorize` hook of the Dovetail server. It gives `None` for a room that is not a Ledger
topic.

## Settings

| Key             | Default                       | Value                                                  |
| --------------- | ----------------------------- | ------------------------------------------------------ |
| `HANDLERS`      | `[]`                          | The handler classes, or their dotted paths.            |
| `PRESENTERS`    | `[]`                          | The presenters, or their dotted paths.                 |
| `VIEWS`         | `[]`                          | The view classes, or their dotted paths.               |
| `PROCESSES`     | `[]`                          | The process classes, or their dotted paths.            |
| `CLOCKS`        | `[]`                          | The clock classes, or their dotted paths.              |
| `DATABASE`      | `"default"`                   | The database alias of the table.                       |
| `STORE`         | `DjangoStore(using=DATABASE)` | A message store, or a function that makes it.          |
| `PUBLISHER`     | none                          | Publishes the topics.                                  |
| `CURRENT_USER`  | `request.user`, if signed in  | `current_user(request)` for the Ledger routes.         |
| `USER_ID`       | the `ACTOR` of Scribe         | `user_id(user)`: the user of a command.                |
| `MAX_ATTEMPTS`  | `3`                           | The attempts of a handler after version conflicts.     |
| `POLL_INTERVAL` | `0.1`                         | The seconds that `ledger_consume` waits after an empty read. |
| `INSPECT_ALLOWED` | no user                     | `inspect_allowed(user)`: the policy of the inspect routes. |
| `CLOCK`         | now, in UTC                   | `clock()`: the time of the runtime. The time of a command comes from it. |

## Views

An inline view writes its rows in the transaction of the events, through the ORM. Use
`select_for_update()` to read a row that you change. If the view raises, the command writes no
events. An async view runs in `ledger_consume`. See
[docs/views-and-processes.md](../../docs/views-and-processes.md).

## Management commands

| Command                                  | Does                                                   |
| ---------------------------------------- | ------------------------------------------------------ |
| `ledger_consume`                         | Runs the host: the consumers of the command streams, the async views, the processes and the clocks. `--once` reads one time. `--group-member` and `--group-size` make a consumer group. |
| `ledger_rebuild <view>`                  | Clears the view, applies each event again and moves the consumer of the view to the end. |
| `ledger_streams <category>`              | Lists the streams of a category.                       |
| `ledger_read <name>`                     | Prints the messages of a stream, or of a category, as JSON lines. `--position` and `--limit`. |
| `ledger_replay <stream>`                 | Prints the entity after each message of a stream.      |
| `ledger_rewind <name>`                   | Moves the consumers with the name back to the start: each member of a consumer group. Stop each host first. `--group-member` and `--group-size` move only that member. |
| `ledger_snapshots_drop <category> [id]`  | Makes the store ignore the snapshots of a category, or of one entity. |
| `ledger_conformance --yes`               | Runs the store suite on the database. Use a test database. |
| `ledger_contract --output <path>`        | Writes `ledger-contract.json` for `ledger-ember-types`. |

See [docs/cli.md](../../docs/cli.md) for the commands and the inspect routes.

**A consumer group of ledger-django 0.1 lost messages:** see
[Upgrade a group of Ledger 0.1](../../docs/views-and-processes.md#upgrade-a-group-of-ledger-01).

## Tests

```sh
cd python
uv sync --all-packages
uv run pytest ledger-django/tests
```

SQLite always runs. Set `LEDGER_DATABASE_URL` (PostgreSQL) and `LEDGER_MYSQL_URL` (MySQL 8.4 or
later; MySQL 8.0 with Django 5.2) to run the suites on those databases too.
