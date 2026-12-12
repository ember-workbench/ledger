// Random sequences of commands on one account. After each command:
//
// - the rule of the totals holds (../../domain.md), and the balance is not less than zero,
// - the balance is the sum of the lots and the holds,
// - the entity from the snapshots equals the entity from the full stream,
// - the views agree with the entity.
//
// LEDGER_PROPERTY_RUNS=<n> sets the count of sequences (25 by default).
// LEDGER_PROPERTY_SEED=<n> runs one sequence again.
import { expect, it } from 'vitest'
import { Host, MemoryStore, type Message, type Result } from '@ledger-ts/server'
import { FixedClock } from '@ledger-ts/server/testing'
import {
  Adjust,
  Capture,
  CloseAccount,
  Earn,
  EarnReversed,
  Expire,
  ExtendExpiry,
  heldPoints,
  KINDS,
  OpenAccount,
  PointsAccount,
  PointsAdjusted,
  PointsEarned,
  PointsExpired,
  PointsForfeited,
  PointsRedeemed,
  Redeem,
  RedemptionRefunded,
  Refund,
  ReinstateAccount,
  Release,
  Reserve,
  ReverseEarn,
  rewardsRuntime,
  readBalance,
  readExpiringLots,
  readStatement,
  SuspendAccount,
  time,
  TransferReceived,
  TransferReturned,
  TransferSent,
  type Account,
} from '../src/index.js'

const ACCOUNT = 'm1+gold'
const DAY = 86_400

/** A small seeded random source (mulberry32), so a seed gives the same sequence each time. */
class Random {
  #state: number

  constructor(seed: number) {
    this.#state = seed >>> 0
  }

  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0
    let t = this.#state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }

  /** An integer from `low` to `high`, both included. */
  int(low: number, high: number): number {
    return low + Math.floor(this.next() * (high - low + 1))
  }

  choice<T>(items: T[]): T {
    return items[Math.floor(this.next() * items.length)]!
  }
}

const pointsIn = (event: Message<any>): number => {
  switch (event.type) {
    case PointsEarned.type:
    case RedemptionRefunded.type:
    case TransferReceived.type:
    case TransferReturned.type:
      return event.data.points
    case PointsAdjusted.type:
      return Math.max(event.data.points, 0)
    default:
      return 0
  }
}

const pointsOut = (event: Message<any>): number => {
  switch (event.type) {
    case PointsEarned.type:
    case RedemptionRefunded.type:
      return event.data.debtPaid
    case PointsRedeemed.type:
    case PointsExpired.type:
    case PointsForfeited.type:
    case TransferSent.type:
      return event.data.points
    case EarnReversed.type:
      return event.data.points + heldPoints(event)
    case PointsAdjusted.type:
      return Math.max(-event.data.points, 0)
    default:
      return 0
  }
}

const EVENT_TYPES = new Map([...KINDS.keys()].map((type) => [type.type, type]))

const seeds = (): number[] => {
  if (process.env['LEDGER_PROPERTY_SEED']) return [Number(process.env['LEDGER_PROPERTY_SEED'])]
  const runs = Number(process.env['LEDGER_PROPERTY_RUNS'] ?? 25)
  return Array.from({ length: runs }, (_, index) => index + 1)
}

type Ids = { earn: string[]; hold: string[]; redemption: string[] }

function nextCommand(random: Random, step: number, clock: FixedClock, ids: Ids): Message<any> {
  const at = (seconds: number) => time(new Date(clock.now().getTime() + seconds * 1000))
  const pick = (kind: keyof Ids) => (ids[kind].length === 0 || random.next() < 0.1 ? `x${step}` : random.choice(ids[kind].slice(-3)))
  const accountId = ACCOUNT
  const roll = random.int(0, 99)
  if (roll < 25) {
    const availableTime = random.next() < 0.3 ? at(random.int(1, 5) * DAY) : null
    return Earn.create({
      accountId,
      reference: `o${step}`,
      points: random.int(1, 100),
      source: 'purchase',
      expiryTime: at(random.int(1, 60) * DAY),
      availableTime,
    })
  }
  if (roll < 40) return Redeem.create({ accountId, redemptionId: `r${step}`, points: random.int(1, 120) })
  if (roll < 50) return Reserve.create({ accountId, holdId: `h${step}`, points: random.int(1, 80), endTime: at(random.int(1, 72) * 3600) })
  if (roll < 55) return Capture.create({ accountId, holdId: pick('hold') })
  if (roll < 60) return Release.create({ accountId, holdId: pick('hold') })
  if (roll < 66) return ReverseEarn.create({ accountId, reference: pick('earn') })
  if (roll < 72) return Refund.create({ accountId, redemptionId: pick('redemption') })
  if (roll < 80) {
    const points = random.next() < 0.5 ? random.int(1, 50) : -random.int(1, 80)
    const expiryTime = points > 0 ? at(random.int(1, 60) * DAY) : null
    return Adjust.create({ accountId, adjustmentId: `j${step}`, points, reasonCode: 'test', expiryTime })
  }
  if (roll < 90) return Expire.create({ accountId })
  if (roll < 95) return ExtendExpiry.create({ accountId, expiryTime: at(random.int(1, 90) * DAY) })
  if (roll < 97) return SuspendAccount.create({ accountId })
  if (roll < 99) return ReinstateAccount.create({ accountId })
  return random.next() < 0.3 ? CloseAccount.create({ accountId }) : Expire.create({ accountId })
}

function remember(ids: Ids, command: Message<any>, result: Result): void {
  if (result.status !== 'accepted' || result.events.length === 0) return
  const remove = (items: string[], id: string) => items.splice(items.indexOf(id), 1)
  switch (command.type) {
    case Earn.type:
      return void ids.earn.push(command.data.reference)
    case Reserve.type:
      return void ids.hold.push(command.data.holdId)
    case Redeem.type:
      return void ids.redemption.push(command.data.redemptionId)
    case Capture.type:
      ids.redemption.push(command.data.holdId)
      return void remove(ids.hold, command.data.holdId)
    case Release.type:
      return void remove(ids.hold, command.data.holdId)
  }
}

async function settle(host: Host): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    const counts = await host.consume()
    if (Object.values(counts).reduce((sum, value) => sum + value, 0) === 0) return
  }
}

async function check(store: MemoryStore, runtime: ReturnType<typeof rewardsRuntime>, label: string): Promise<void> {
  const events = (await store.readStream(`pointsAccount-${ACCOUNT}`, { batchSize: 10_000 }))
    .map((message) => EVENT_TYPES.get(message.type)?.build(message))
    .filter((event): event is Message<any> => event !== undefined)
  const entities = runtime.storeFor('pointsAccount')
  const account = (await entities.fetch(ACCOUNT, { useCache: false })).entity as Account
  const full = (await entities.fetch(ACCOUNT, { useCache: false, snapshots: false })).entity as Account
  const total = <T>(items: T[], points: (item: T) => number) => items.reduce((sum, item) => sum + points(item), 0)

  expect(total(events, pointsIn) - total(events, pointsOut), `${label}: the totals`).toBe(account.balance)
  expect(account.balance, label).toBeGreaterThanOrEqual(0)
  expect(account.debt, label).toBeGreaterThanOrEqual(0)
  expect(
    account.lots.every((lot) => lot.remaining >= 0),
    `${label}: a lot is less than zero`,
  ).toBe(true)
  expect(total(account.lots, (lot) => lot.remaining) + account.reserved, `${label}: the lots`).toBe(account.balance)
  expect(
    total(account.holds, (hold) => hold.points),
    `${label}: the holds`,
  ).toBe(account.reserved)
  for (const hold of account.holds)
    expect(
      total(hold.allocations, (item) => item.points),
      `${label}: a hold`,
    ).toBe(hold.points)
  expect(PointsAccount.shape.dump(full), `${label}: the snapshot`).toEqual(PointsAccount.shape.dump(account))

  const row = readBalance(ACCOUNT)
  expect([row['balance'], row['reserved'], row['debt'], row['status']], `${label}: the balances view`).toEqual([
    account.balance,
    account.reserved,
    account.debt,
    account.status,
  ])
  const statement = readStatement(ACCOUNT)
  if (statement['exists']) expect(statement['rows'].at(-1).balance, `${label}: the statement`).toBe(account.balance)
  const lots = readExpiringLots(ACCOUNT)
  expect(
    total(lots['lots'] ?? [], (lot: any) => lot.points),
    `${label}: the expiring lots`,
  ).toBe(total(account.lots, (lot) => lot.remaining))
}

async function runSequence(seed: number): Promise<void> {
  const random = new Random(seed)
  const clock = new FixedClock('2026-01-01T00:00:00Z')
  const store = new MemoryStore()
  const runtime = rewardsRuntime(store, { clock: clock.now })
  const host = new Host(runtime)
  const ids: Ids = { earn: [], hold: [], redemption: [] }
  await runtime.sendCommand(OpenAccount.create({ accountId: ACCOUNT }))
  for (let step = 0; step < 60; step += 1) {
    clock.advance(random.next() < 0.9 ? random.int(0, 3 * 3600) : random.int(0, 10 * DAY))
    const command = nextCommand(random, step, clock, ids)
    const result = await runtime.sendCommand(command, { mode: 'direct' })
    remember(ids, command, result)
    await settle(host)
    await check(store, runtime, `seed ${seed}, step ${step}, ${command.type} ${JSON.stringify(command.data)}`)
  }
}

it('the totals hold after each command', async () => {
  for (const seed of seeds()) await runSequence(seed)
})
