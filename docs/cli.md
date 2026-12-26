# The command line and the inspector

Each server package has the same commands. They read the message store of the app, so run them
where the app runs, with its settings.

## The commands

| Does | Rails | Django | FastAPI | Node |
| ---- | ----- | ------ | ------- | ---- |
| Run the host: the consumers and the clocks | `bin/rails ledger:consume` | `manage.py ledger_consume` | `ledger-fastapi consume <app>` | `npx ledger-ts host <module>` |
| List the streams of a category | `bin/rails "ledger:streams[account]"` | `manage.py ledger_streams account` | `ledger-fastapi streams <app> account` | `npx ledger-ts streams <module> account` |
| Print the messages of a stream or a category | `bin/rails "ledger:read[account-1,0,100]"` | `manage.py ledger_read account-1 --position 0 --limit 100` | `ledger-fastapi read <app> account-1` | `npx ledger-ts read <module> account-1` |
| Print the entity after each message | `bin/rails "ledger:replay[account-1]"` | `manage.py ledger_replay account-1` | `ledger-fastapi replay <app> account-1` | `npx ledger-ts replay <module> account-1` |
| Rebuild a view | `bin/rails "ledger:rebuild[balances]"` | `manage.py ledger_rebuild balances` | `ledger-fastapi rebuild <app> balances` | `npx ledger-ts rebuild <module> balances` |
| Move a consumer back to the start | `bin/rails "ledger:rewind[balances]"` | `manage.py ledger_rewind balances` | `ledger-fastapi rewind <app> balances` | `npx ledger-ts rewind <module> balances` |
| Drop the snapshots of a category or an entity | `bin/rails "ledger:snapshots:drop[account,1]"` | `manage.py ledger_snapshots_drop account 1` | `ledger-fastapi snapshots-drop <app> account 1` | `npx ledger-ts snapshots-drop <module> account 1` |
| Write `ledger-contract.json` | `bin/rails ledger:contract` | `manage.py ledger_contract` | `ledger-fastapi contract <app>` | `npx ledger-ts contract <module>` |
| Run the store suite on the database | `CONFIRM=yes bin/rails ledger:conformance` | `manage.py ledger_conformance --yes` | `ledger-fastapi conformance <app> --yes` | `npx ledger-ts conformance <module> --yes` |

`<app>` is the `Ledger` object of FastAPI as `module:attribute`. `<module>` is a JavaScript
module that exports the runtime as `runtime` or as the default export: a `Runtime`, or a function
that gives one.

A read and a replay print one JSON object on each line, so you can send them to `jq`. A command
that fails gives the exit status 1.

### Notes

- **`streams` and a read of a category read the whole category.** Use them on a test database,
  or with a category that is not large.
- **`rewind`: stop each host first.** A host that runs keeps the position of each consumer in
  memory, and writes it again.
- **`rewind` and `rebuild` move each member of a consumer group**, for a group of each size. They
  need no option for this. To rewind only one member, give the member and the size of its group:
  `--group-member 1 --group-size 2`, or `bin/rails "ledger:rewind[balances,1,2]"`. See
  [Consumer groups](views-and-processes.md#consumer-groups).
- **`rewind host` moves the command consumers.** The runtime skips a command that is handled, and
  runs a command that is not.
- **`streams account:command+position` lists the positions of the command consumers**, with one
  stream for each member of a group. `read account:command+position-host+0of2` prints the positions
  of one member. A view and a process have their positions in `account:position`.
- **A snapshot drop does not delete a message.** It writes `ledger.snapshot_dropped` to each
  snapshot stream. The store then reads the full stream, and writes a new snapshot. Drop the
  snapshots after a change of a projection that the schema version does not show.
- **`conformance` writes streams in new test categories.** Use a test database. Each command asks
  for a confirmation (`CONFIRM=yes` or `--yes`).

## The inspect routes

The server packages have two routes for `<LedgerInspector>` and for admin tools:

```
GET /ledger/inspect/categories/<category>
GET /ledger/inspect/streams/<stream name>?position=<n>&limit=<n>
```

The `inspect_allowed` policy decides. It is a function of the user. The default allows no user:
the routes show each message and each entity, so allow only admins.

| Server  | The policy                                                       |
| ------- | ---------------------------------------------------------------- |
| Rails   | `config.inspect_allowed = ->(user) { user&.admin? }`             |
| Django  | `"INSPECT_ALLOWED": "myapp.ledger.inspect_allowed"` in `LEDGER`  |
| FastAPI | `Ledger(..., inspect_allowed=lambda user: user.is_admin)`        |
| Node    | `ledgerFetch({ ..., inspectAllowed: (user) => user?.admin === true })` |

The answer of a stream:

```json
{
  "streamName": "points-a1",
  "messages": [
    { "id": "…", "type": "points.credited", "streamName": "points-a1", "position": "2",
      "globalPosition": "7", "time": "2026-12-12T10:00:00.000Z", "data": { "points": 25 },
      "metadata": { "causationMessageId": "…" } }
  ],
  "entities": [ { "position": "2", "type": "points.credited", "entity": { "balance": 25 } } ]
}
```

`entities` has the entity after each message of the stream, from the start, with no cache and no
snapshot. It is `null` for a stream that is not the stream of an entity, for example a command
stream. The answer of a category is `{ "category": "points", "streams": [...] }`, with the
version, the type and the time of the last message of each stream.

## `<LedgerInspector>`

```ts
import LedgerInspector from '@ledger-ts/ember/components/ledger-inspector'
```

```hbs
<LedgerInspector />                                  {{! the streams of the page }}
<LedgerInspector @streams={{array "points-a1"}} />   {{! the streams that you give }}
```

With no `@streams`, the component shows the streams of the entities that the page watches
(`ledger.streamsOnPage`). Select a stream to read its messages. Select a message to see its data,
its metadata, and the entity after it, with the fields that the message changed. A user that the
policy does not allow sees "You cannot inspect the streams."

`InspectorModel` of `@ledger-ts/ember` has the state of the component, for a component of your
own.
