# @ledger-ts/server

The Node core of [Ledger](../../README.md): event sourcing on the server, in TypeScript, for Ember
apps. Commands run through [Scribe](https://www.npmjs.com/package/@scribe-ts/server). Results go to
the client on [Dovetail](https://www.npmjs.com/package/@dovetail-ts/server) topics.

Status: 0.x, in development.

## Install

```sh
pnpm add @ledger-ts/server @scribe-ts/server kysely
```

Kysely is necessary only for the SQL store. Scribe is necessary only for `@ledger-ts/server/scribe`.

## Entry points

| Import                          | Contents                                                          |
| ------------------------------- | ----------------------------------------------------------------- |
| `@ledger-ts/server`             | Messages, entities, projections, handlers, views, processes, clocks, the runtime, the host |
| `@ledger-ts/server/kysely`      | `KyselyStore`, `createLedgerTables`, `dropLedgerTables`           |
| `@ledger-ts/server/scribe`      | `scribeCommands`, `ledgerFetch`                                   |
| `@ledger-ts/server/conformance` | `StoreRunner` and `RuntimeRunner`, to test a store of your own    |
| `@ledger-ts/server/testing`     | `handle`, `project`, `controls`, `FixedClock`, `Harness`          |
| `@ledger-ts/server/tools`       | `Tools`: the commands of the CLI, for a runtime                   |

## Classes

```ts
import { command, entity, event, field, handler, presenter, projection } from '@ledger-ts/server'
import type { EntityState } from '@ledger-ts/server'

export const Account = entity('PointsAccount', {
  balance: field.integer({ default: 0 }),
  status: field.string(),
}, { snapshotEvery: 100 })

export const Credited = event('points.credited', {
  accountId: field.string({ required: true }),
  creditId: field.string({ required: true }),
  points: field.integer({ required: true }),
})

export const CreditRejected = event('points.credit_rejected', {
  accountId: field.string(),
  creditId: field.string(),
  reason: field.string({ required: true }),
})

export const Credit = command('points.credit', {
  accountId: field.string({ required: true }),
  creditId: field.string({ required: true }),
  points: field.integer({ required: true }),
}, {
  idField: 'accountId',
  title: 'Credit points',                 // the Scribe title
  entityFrom: 'points_account',           // the ID comes from the Scribe context
  reserve: { category: 'creditReference', field: 'creditId', rejection: CreditRejected },
  rejects: [{ event: CreditRejected, reasons: ['not_open'] }],
})

export const accountProjection = projection(Account)
  .apply(Credited, (account, credited) => { account.balance += credited.data.points })

export const accountHandler = handler({ category: 'points', projection: accountProjection })
  .handle(Credit, (credit, account, h) => {
    if (account.status !== 'open') return void h.reject(CreditRejected, credit, { reason: 'not_open' })
    h.write(Credited.follow(credit))
  })

export const accountPresenter = presenter<EntityState<typeof Account>>({
  name: 'points_account',
  category: 'points',
  fields: { balance: 'integer' },
  allowed: (user, id) => user != null,       // no policy: no access
  present: (account) => ({ balance: account.balance }),
})
```

In a handler function, `h.time` is the time of the command: the runtime clock when the command
came in, the same in each attempt. Decide with `h.time`, not with `new Date()`.

A command with `mode: 'async'` is not handled in the request. The client gets `pending` and the
topic to wait on.

## Server

```ts
import { createServer, memoryStore } from '@scribe-ts/server'
import { Host, Runtime, dovetailPublisher } from '@ledger-ts/server'
import { KyselyStore } from '@ledger-ts/server/kysely'
import { ledgerFetch, scribeCommands } from '@ledger-ts/server/scribe'

const runtime = new Runtime({
  messageStore: new KyselyStore(db, { dialect: 'postgres' }),
  handlers: [accountHandler],
  presenters: [accountPresenter],
  publisher: dovetailPublisher(dovetail),     // without Dovetail: no topics
})

const scribe = createServer({ store: memoryStore(), user, commands: scribeCommands({ runtime }) })
const ledger = ledgerFetch({ scribe, runtime, user, userId: (user) => user?.id ?? null })
// Mount `ledger` as a fetch handler: Hono, Next.js route handlers, or any server with fetch.
```

Run the host in its own process: `new Host(runtime).run()`. Its consumers handle the async
commands, finish the direct commands that a request did not finish, and run the async views and
the processes. It also runs the clocks.

`inspectAllowed: (user) => ...` in the options of `ledgerFetch` opens the inspect routes to the
users that the policy allows. The default allows no user.

Use `authorizeTopic(options, user, room, action)` in the Dovetail `authorize` hook. It answers for
the `ledger.*` rooms and gives `null` for other rooms.

## Views, processes and clocks

```ts
import { defineClock, defineProcess, view } from '@ledger-ts/server'

export const balances = view({ name: 'balances', reads: ['points'], mode: 'inline', clear })
  .apply(Credited, async (credited, { transaction }) => {
    const db = transaction?.db as Kysely<AppTables>   // the transaction of the events
    await db.updateTable('balances') /* ... */ .execute()
  })

export const transfers = defineProcess({ name: 'transfer', reads: ['transfer', { category: 'points', correlation: 'transfer' }] })
  .on(TransferStarted, (started, p) => p.sendCommand(Debit.create({ /* ... */ })))

export const expiry = defineClock({ name: 'expiry', every: 300, tick: async (now, c) => { /* c.sendCommand(...) */ } })

const runtime = new Runtime({ messageStore, handlers, views: [balances], processes: [transfers], clocks: [expiry] })
await runtime.rebuildView('balances')
```

An inline view needs a store with `transaction`. See
[docs/views-and-processes.md](../../docs/views-and-processes.md). `toCloudEvent(message, { source })`
gives the CloudEvents form of a message. For the test kit, see [docs/testing.md](../../docs/testing.md).

## Command line

`npx ledger-ts <command> <module>`. The module exports the runtime as `runtime` or as the default
export. The commands are `host`, `streams`, `read`, `replay`, `rebuild`, `rewind`,
`snapshots-drop`, `contract` and `conformance`. See [docs/cli.md](../../docs/cli.md).

`host --group-member 0 --group-size 2` is one member of a consumer group. **A consumer group of
@ledger-ts/server 0.1 lost messages:** see
[Upgrade a group of Ledger 0.1](../../docs/views-and-processes.md#upgrade-a-group-of-ledger-01).

## Stores

| Store                          | Use                                                       |
| ------------------------------ | --------------------------------------------------------- |
| `MemoryStore`                  | Tests and examples                                        |
| `KyselyStore` with `postgres`  | Production                                                |
| `KyselyStore` with `mysql`     | Production                                                |
| `KyselyStore` with `sqlite`    | Development. One connection, so no late-commit protection |

The table is the same as the table of the Rails and Django adapters: see
[docs/sql-table.md](../../docs/sql-table.md). Make it with `createLedgerTables(db, { dialect })`.

A store of your own implements `MessageStore`. Run the conformance suites on it:

```ts
import { StoreRunner } from '@ledger-ts/server/conformance'

for (const kase of new StoreRunner(null as never).cases()) {
  it(kase.name, async (context) => {
    const runner = new StoreRunner(new MyStore())
    if (!runner.supported(kase)) return context.skip()
    await runner.run(kase)
  })
}
```

## Tests

```sh
pnpm test                                   # memory and SQLite
LEDGER_DATABASE_URL=postgres://... \
LEDGER_MYSQL_URL=mysql://... pnpm test      # also PostgreSQL and MySQL
```
