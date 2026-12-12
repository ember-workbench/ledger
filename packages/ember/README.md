# @ledger-ts/ember

The Ember client of [Ledger](../../README.md). The server does the work: Rails, Django or Node.
This package runs the commands through [Scribe](https://www.npmjs.com/package/@scribe-ts/commands-client),
waits on the [Dovetail](https://www.npmjs.com/package/@dovetail-ts/core) topic of an async command,
and shows entities that stay current.

Status: 0.x, in development. Ember 6.12 or later.

## Install

```sh
pnpm add @ledger-ts/ember
```

## Types from the contract

The server writes `ledger-contract.json` (`bin/rails ledger:contract`, or `contract(runtime)` in
Node). Write the types from it:

```sh
pnpm ledger-ember-types ledger-contract.json app/ledger/contract.ts
```

The file has a ref for each command and each presenter, and the data type of each event:

```ts
export const PointsRedeem = commandRef<{ points: number }, { points_account: string }, 'insufficient_points'>('points.redeem')
export const Wallet = presenterRef<{ available?: number }>('wallet', 'pointsAccount')
```

A command with `entityFrom` takes its entity ID from the Scribe context, not from the arguments.

## Configure

```ts
// app/services/ledger.ts
export { LedgerService as default } from '@ledger-ts/ember'

// app/routes/application.ts
import Route from '@ember/routing/route'
import { service } from '@ember/service'
import { dovetailTopics, type LedgerService } from '@ledger-ts/ember'

export default class ApplicationRoute extends Route {
  @service declare dovetail: DovetailService // @dovetail-ts/ember
  @service declare ledger: LedgerService

  beforeModel() {
    this.ledger.configure({
      scribeUrl: '/scribe',
      baseUrl: '/ledger',
      // The Dovetail service makes its connection in configure(): the topics read it later.
      topics: dovetailTopics(() => this.dovetail.connection), // without topics, the client polls
    })
  }
}
```

## Use

```ts
import Component from '@glimmer/component'
import { tracked } from '@glimmer/tracking'
import { service } from '@ember/service'
import { entity, type LedgerService } from '@ledger-ts/ember'
import { PointsRedeem, Wallet } from 'my-app/ledger/contract'

export default class WalletCard extends Component<{ Args: { accountId: string } }> {
  @service declare ledger: LedgerService
  @tracked error: string | null = null

  wallet = entity(this, Wallet, () => this.args.accountId)

  redeem = async (points: number) => {
    const result = await this.ledger.run(PointsRedeem, { points }, { points_account: this.args.accountId })
    if (result.rejected) this.error = result.reason // 'insufficient_points'
  }

  <template>
    <p>{{this.wallet.value.available}} points</p>
  </template>
}
```

- `run()` gives the same result for both modes. A direct command gives its result in the
  answer. For an async command, `run()` joins the command topic, reads the result one time, and
  waits for the topic. After `waitMs` (10 s), the result has the status `pending`: read it later
  with `ledger.result(commandId)`, or wait again with `ledger.wait(result)`.
- An error answer (`422`, `403`, `409`) throws the `CommandError` of Scribe.
- A retry with the same `clientId` runs nothing again. Scribe gives its first answer (`200`), or
  the server gives the first result. Both give `result.replayed === true`.
- `entity()` reads the presenter, joins the entity topic, and reads again after each change and
  after each reconnect. It stops when its parent is destroyed.
- Each request and each wait is a test waiter, so `await settled()` waits for them.

## The inspector

```ts
import LedgerInspector from '@ledger-ts/ember/components/ledger-inspector'
```

`<LedgerInspector />` shows the streams of the entities that the page watches. Select a stream
to read its messages, and the entity after each message. The server decides who can use it: see
[docs/cli.md](../../docs/cli.md).

## Tests

`@ledger-ts/ember/test-support` has `FakeLedger`, a fake server that runs in the browser:

```ts
import { FakeLedger } from '@ledger-ts/ember/test-support'

const ledger = new FakeLedger()
  .command('points.redeem', { status: 'rejected', reason: 'insufficient_points' })
  .presenter(Wallet, 'a1', { available: 40 })
this.owner.lookup('service:ledger').configure(ledger.clientOptions())

// An async command: answer pending, then finish it on the topic.
ledger.command('points.expire', { status: 'pending' })
ledger.finish(ledger.runs[0].clientId, { status: 'accepted' })

// A new value of a presenter is a new version, sent on the entity topic.
ledger.presenter(Wallet, 'a1', { available: 30 })
```

## Entry points

| Import                          | Contents                                                     |
| ------------------------------- | ------------------------------------------------------------ |
| `@ledger-ts/ember`              | `LedgerService`, `entity()`, and the client                  |
| `@ledger-ts/ember/client`       | `LedgerClient`, `dovetailTopics`, the refs. No Ember imports |
| `@ledger-ts/ember/test-support` | `FakeLedger`, `MemoryTopics`                                 |
| `@ledger-ts/ember/codegen`      | `generateTypes(contract)`                                    |
| `@ledger-ts/ember/components/ledger-inspector` | `<LedgerInspector>`                           |
