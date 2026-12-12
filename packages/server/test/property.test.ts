// Random command sequences on the account fixture (docs/plan.md, the runtime suite). After each
// sequence:
//
// - the entity from the snapshots equals the entity from the full stream,
// - the entity equals a model of the rules,
// - a second run of each command writes nothing and replays the first result.
//
// LEDGER_PROPERTY_SEED=<n> runs one seed. LEDGER_PROPERTY_RUNS=<n> changes the count of seeds.
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Consumer, EntityStore, MemoryStore, type Runtime } from '../src/index.js'
import { accountProjection, accountRuntime } from './support/account.js'

const ACCOUNTS = 2
const COMMANDS = 60

type Data = Record<string, any>
type Sent = [string, string, Data]

/** A small seeded random generator (mulberry32). */
function random(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, below: (n: number) => Math.floor(next() * n), between: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)) }
}

/**
 * The rules of fixture.md, with no message store. Commands are handled in the order of the
 * runtime: an async command waits for the consumer, or for a direct command of its account.
 */
class Model {
  readonly accounts = new Map<string, { status: string | null; balance: number }>()
  readonly references = new Map<string, string>()
  readonly results = new Map<string, [string, string | null]>()
  pending: Sent[] = []

  account(id: string) {
    let account = this.accounts.get(id)
    if (!account) this.accounts.set(id, (account = { status: null, balance: 0 }))
    return account
  }

  send(command: Sent, mode: string) {
    this.pending.push(command)
    if (mode === 'async') return
    const accountId = command[2]['accountId']
    const mine = this.pending.filter(([, , data]) => data['accountId'] === accountId)
    this.pending = this.pending.filter(([, , data]) => data['accountId'] !== accountId)
    for (const item of mine) this.results.set(item[0], this.apply(...item))
  }

  consume() {
    for (const item of this.pending) this.results.set(item[0], this.apply(...item))
    this.pending = []
  }

  apply(commandId: string, type: string, data: Data): [string, string | null] {
    const account = this.account(data['accountId'])
    switch (type) {
      case 'account.open':
        if (account.status) return ['rejected', 'already_open']
        account.status = 'open'
        break
      case 'account.deposit': {
        if (!this.references.has(data['depositId'])) this.references.set(data['depositId'], commandId)
        if (this.references.get(data['depositId']) !== commandId) return ['rejected', 'duplicate_reference']
        if (account.status !== 'open') return ['rejected', 'not_open']
        account.balance += data['amount']
        break
      }
      case 'account.withdraw':
        if (account.status !== 'open') return ['rejected', 'not_open']
        if (account.balance < data['amount']) return ['rejected', 'insufficient_funds']
        account.balance -= data['amount']
        break
      case 'account.close':
        if (account.status !== 'open') return ['rejected', 'not_open']
        if (account.balance !== 0) return ['rejected', 'balance_not_zero']
        account.status = 'closed'
        break
    }
    return ['accepted', null]
  }
}

function randomCommand(rng: ReturnType<typeof random>, ids: string[]): [string, Data] {
  const accountId = ids[rng.below(ids.length)]!
  const roll = rng.below(100)
  if (roll < 10) return ['account.open', { accountId, customerId: 'c' }]
  if (roll < 55) {
    let amount = rng.between(1, 50)
    if (amount === 13) amount += 1 // The fixture view fails on a deposit of 13.
    return ['account.deposit', { accountId, depositId: `d${rng.below(30)}`, amount }]
  }
  if (roll < 85) return ['account.withdraw', { accountId, withdrawalId: randomUUID(), amount: rng.between(1, 60) }]
  if (roll < 92) return ['account.close', { accountId }]
  return ['account.touch', { accountId }]
}

const consume = (runtime: Runtime, store: MemoryStore) =>
  new Consumer({ messageStore: store, category: 'account:command', name: 'property' }).runOnce((message) => runtime.consumeCommand(message))

const seeds = process.env['LEDGER_PROPERTY_SEED']
  ? [Number(process.env['LEDGER_PROPERTY_SEED'])]
  : Array.from({ length: Number(process.env['LEDGER_PROPERTY_RUNS'] ?? 25) }, (_, index) => index + 1)

describe('random command sequences', () => {
  it.each(seeds)('seed %i', async (seed) => {
    const rng = random(seed)
    const store = new MemoryStore()
    const runtime = accountRuntime(store)
    const model = new Model()
    const ids = Array.from({ length: ACCOUNTS }, (_, index) => `p${seed}-${index}`)
    const sent: Sent[] = []

    for (let step = 0; step < COMMANDS; step += 1) {
      if (sent.length > 0 && rng.next() < 0.1) {
        const [id, type, data] = sent[rng.below(sent.length)]!
        expect((await runtime.sendCommand(type, { data, id })).replayed, `seed ${seed}: ${id}`).toBe(true)
        continue
      }
      const id = randomUUID()
      const [type, data] = randomCommand(rng, ids)
      const mode = rng.next() < 0.3 ? 'async' : 'direct'
      model.send([id, type, data], mode)
      await runtime.sendCommand(type, { data, id, mode })
      sent.push([id, type, data])
      if (rng.next() < 0.15) {
        model.consume()
        await consume(runtime, store)
      }
    }
    model.consume()
    await consume(runtime, store)

    for (const [id] of sent) {
      const result = await runtime.result(id)
      expect([result.status, result.reason], `seed ${seed}: the result of ${id}`).toEqual(model.results.get(id))
    }

    const shape = accountProjection.entity.shape
    for (const accountId of ids) {
      const fresh = new EntityStore(store, accountProjection, 'account')
      const withSnapshots = await fresh.fetch(accountId, { useCache: false })
      const full = await fresh.fetch(accountId, { useCache: false, snapshots: false })
      expect(shape.dump(withSnapshots.entity), `seed ${seed}: the snapshot entity of ${accountId}`).toEqual(shape.dump(full.entity))
      expect(withSnapshots.commandPosition, `seed ${seed}: the command position`).toBe(full.commandPosition)
      const state = model.account(accountId)
      expect([full.entity.status, full.entity.balance], `seed ${seed}: the model of ${accountId}`).toEqual([state.status, state.balance])
      expect(full.entity.balance).toBeGreaterThanOrEqual(0)
    }

    const streams = ids.flatMap((accountId) => [`account-${accountId}`, `account:command-${accountId}`])
    const versions = async () => Promise.all(streams.map((name) => store.streamVersion(name)))
    const before = await versions()
    for (const [id, type, data] of sent) {
      const first = await runtime.result(id)
      const again = await runtime.sendCommand(type, { data, id })
      expect(again.replayed, `seed ${seed}: the second run of ${id}`).toBe(true)
      expect([again.status, again.reason]).toEqual([first.status, first.reason])
    }
    expect(await versions(), `seed ${seed}: a second run wrote messages`).toEqual(before)
  })
})
