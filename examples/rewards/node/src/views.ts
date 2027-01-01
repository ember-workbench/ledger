// The views of the rewards registry. The rows are in memory: the demo rebuilds the views at start.
import { view, type EventType, type Message, type View } from '@ledger-ts/server'
import {
  AccountClosed,
  AccountOpened,
  AccountReinstated,
  AccountSuspended,
  EarnReversed,
  ExpiryExtended,
  HoldEnded,
  PointsAdjusted,
  PointsEarned,
  PointsExpired,
  PointsForfeited,
  PointsRedeemed,
  PointsReserved,
  RedemptionRefunded,
  ReservationReleased,
  TransferReceived,
  TransferReturned,
  TransferSent,
  allocation,
  heldPoints,
  programOf,
  type Allocation,
} from './domain.js'

type Row = Record<string, any>
const copy = <T>(value: T): T => structuredClone(value)

export class Rows {
  readonly #rows = new Map<string, Row>()

  clear(): void {
    this.#rows.clear()
  }

  get(key: string): Row | undefined {
    const row = this.#rows.get(key)
    return row ? copy(row) : undefined
  }

  all(): Map<string, Row> {
    return copy(this.#rows)
  }

  /** Changes the row of `key` with the event, unless the row has the event already. */
  change(key: string, event: Message<any>, start: Row, change: (row: Row) => void): void {
    let row = this.#rows.get(key)
    if (!row) {
      row = { ...copy(start), version: -1 }
      this.#rows.set(key, row)
    }
    if (row['version'] >= (event.position ?? 0)) return
    change(row)
    row['version'] = event.position
  }

  /** Changes the row of `key`, with no check of the position. */
  update(key: string, start: Row, change: (row: Row) => void): void {
    let row = this.#rows.get(key)
    if (!row) {
      row = copy(start)
      this.#rows.set(key, row)
    }
    change(row)
  }
}

/** A change of the balance, the reserved points and the debt of an account. */
type Changes = [balance: number, reserved: number, debt: number]

const paidChanges = ({ data }: Message<any>): Changes => [data.points - data.debtPaid, 0, -data.debtPaid]
const added = ({ data }: Message<any>): Changes => [data.points, 0, 0]
const removed = ({ data }: Message<any>): Changes => [-data.points, 0, 0]
const holdReturned = ({ data }: Message<any>): Changes => [0, -data.points, 0]

const CHANGES = new Map<string, (event: Message<any>) => Changes>([
  [PointsEarned.type, paidChanges],
  [RedemptionRefunded.type, paidChanges],
  [PointsRedeemed.type, ({ data }) => [-data.points, data.holdId ? -data.points : 0, 0]],
  [PointsReserved.type, ({ data }) => [0, data.points, 0]],
  [ReservationReleased.type, holdReturned],
  [HoldEnded.type, holdReturned],
  [
    EarnReversed.type,
    (event) => {
      const held = heldPoints(event)
      return [-(event.data.points + held), -held, event.data.debt]
    },
  ],
  [PointsAdjusted.type, added],
  [TransferReceived.type, added],
  [TransferReturned.type, added],
  [PointsExpired.type, removed],
  [PointsForfeited.type, removed],
  [TransferSent.type, removed],
])

/** How an event changes the balance, the reserved points and the debt of an account. */
export const changes = (event: Message<any>): Changes => CHANGES.get(event.type)?.(event) ?? [0, 0, 0]

/** The statement kind of each event type, and the field of its reference. */
export const KINDS = new Map<EventType<any>, [string, string | null]>([
  [PointsEarned, ['earned', 'reference']],
  [PointsRedeemed, ['redeemed', 'redemptionId']],
  [PointsReserved, ['reserved', 'holdId']],
  [ReservationReleased, ['released', 'holdId']],
  [HoldEnded, ['hold_ended', 'holdId']],
  [EarnReversed, ['reversed', 'reference']],
  [RedemptionRefunded, ['refunded', 'redemptionId']],
  [PointsAdjusted, ['adjusted', 'adjustmentId']],
  [PointsExpired, ['expired', 'lotId']],
  [PointsForfeited, ['forfeited', null]],
  [TransferSent, ['transfer_sent', 'transferId']],
  [TransferReceived, ['transfer_received', 'transferId']],
  [TransferReturned, ['transfer_returned', 'transferId']],
])

const commandTime = (event: Message<any>): string => String(event.metadata['commandTime'] ?? '')

const applyEach = (target: View, types: Iterable<EventType<any>>, fn: (event: Message<any>) => void): View => {
  for (const type of types) target.apply(type, fn)
  return target
}

// One row for each account: status, balance, reserved, debt.

export const balanceRows = new Rows()
const BALANCE_START = { status: null, program: null, balance: 0, reserved: 0, debt: 0 }
const STATUSES: [EventType<any>, string][] = [
  [AccountSuspended, 'suspended'],
  [AccountReinstated, 'open'],
  [AccountClosed, 'closed'],
]

export const balancesView = view({
  name: 'rewards_balances',
  reads: ['pointsAccount'],
  mode: 'inline',
  clear: () => balanceRows.clear(),
}).apply(AccountOpened, (opened) =>
  balanceRows.change(opened.data.accountId, opened, BALANCE_START, (row) => {
    row['status'] = 'open'
    row['program'] = opened.data.program
  }),
)
for (const [type, status] of STATUSES) {
  balancesView.apply(type, (event) =>
    balanceRows.change(event.data.accountId, event, BALANCE_START, (row) => void (row['status'] = status)),
  )
}
applyEach(balancesView, KINDS.keys(), (event) =>
  balanceRows.change(event.data.accountId, event, BALANCE_START, (row) => {
    const [balance, reserved, debt] = changes(event)
    row['balance'] += balance
    row['reserved'] = event.type === PointsForfeited.type ? 0 : row['reserved'] + reserved
    row['debt'] += debt
  }),
)

export const readBalance = (accountId: string): Row => {
  const row = balanceRows.get(accountId)
  return row ? { ...row, exists: true } : { exists: false }
}

export const allBalances = (): Row[] =>
  [...balanceRows.all()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([accountId, row]) => ({ ...row, accountId }))

// One row for each event of the kinds above.

export const statementRows = new Rows()

export const statementView = applyEach(
  view({ name: 'rewards_statement', reads: ['pointsAccount'], clear: () => statementRows.clear() }),
  KINDS.keys(),
  (event) => {
    const [kind, reference] = [...KINDS].find(([type]) => type.type === event.type)![1]
    statementRows.change(event.data.accountId, event, { balance: 0, rows: [] }, (row) => {
      const points = changes(event)[0]
      row['balance'] += points
      row['rows'].push({
        position: event.position,
        time: commandTime(event),
        kind,
        points,
        reference: reference ? event.data[reference] : null,
        balance: row['balance'],
      })
    })
  },
)

export const readStatement = (accountId: string): Row => {
  const row = statementRows.get(accountId)
  return row ? { exists: true, rows: row['rows'] } : { exists: false }
}

// One row for each lot with points left, and one for each hold. The expiry clock reads it.

export const expiringRows = new Rows()

const addLots = (row: Row, items: Allocation[]) => {
  for (const item of items) {
    const lot = (row['lots'][item.lotId] ??= { points: 0, expiryTime: item.expiryTime })
    lot.points += item.points
    if (lot.points <= 0) delete row['lots'][item.lotId]
  }
}
const takeLots = (row: Row, items: Allocation[]) =>
  addLots(
    row,
    items.map((item) => allocation(item.lotId, -item.points)),
  )

const returnHold = (row: Row, data: any) => {
  delete row['holds'][data.holdId]
  addLots(row, data.allocations)
}
const addTransferred = (row: Row, data: any) => addLots(row, data.lots)

/** How an event of each type changes the lots and the holds of an account. */
const LOT_CHANGES = new Map<string, (row: Row, data: any) => void>([
  [PointsEarned.type, (row, data) => addLots(row, [allocation(data.reference, data.points - data.debtPaid, data.expiryTime)])],
  [
    PointsRedeemed.type,
    (row, data) => {
      if (data.holdId) delete row['holds'][data.holdId]
      else takeLots(row, data.allocations)
    },
  ],
  [
    PointsReserved.type,
    (row, data) => {
      takeLots(row, data.allocations)
      row['holds'][data.holdId] = { points: data.points, endTime: data.endTime }
    },
  ],
  [ReservationReleased.type, returnHold],
  [HoldEnded.type, returnHold],
  [
    EarnReversed.type,
    (row, data) => {
      delete row['lots'][data.reference]
      for (const held of data.held) if (row['holds'][held.holdId]) row['holds'][held.holdId].points -= held.points
    },
  ],
  [RedemptionRefunded.type, (row, data) => addLots(row, [...data.allocations, ...data.newLots])],
  [
    PointsAdjusted.type,
    (row, data) => {
      if (data.points > 0) addLots(row, [allocation(data.adjustmentId, data.points, data.expiryTime)])
      else takeLots(row, data.allocations)
    },
  ],
  [PointsExpired.type, (row, data) => takeLots(row, [allocation(data.lotId, data.points)])],
  [
    ExpiryExtended.type,
    (row, data) => {
      if (row['lots'][data.lotId]) row['lots'][data.lotId].expiryTime = data.expiryTime
    },
  ],
  [
    PointsForfeited.type,
    (row) => {
      row['lots'] = {}
      row['holds'] = {}
    },
  ],
  [TransferSent.type, (row, data) => takeLots(row, data.allocations)],
  [TransferReceived.type, addTransferred],
  [TransferReturned.type, addTransferred],
])

export const expiringLotsView = applyEach(
  view({ name: 'rewards_expiring_lots', reads: ['pointsAccount'], mode: 'inline', clear: () => expiringRows.clear() }),
  [...KINDS.keys(), ExpiryExtended],
  (event) =>
    expiringRows.change(event.data.accountId, event, { lots: {}, holds: {} }, (row) => LOT_CHANGES.get(event.type)?.(row, event.data)),
)

const byKeys =
  (...keys: string[]) =>
  (a: Row, b: Row): number => {
    for (const key of keys) if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
    return 0
  }

export const readExpiringLots = (accountId: string): Row => {
  const row = expiringRows.get(accountId)
  if (!row) return { exists: false }
  const lots = Object.entries(row['lots']).map(([lotId, lot]: [string, any]) => ({ lotId, ...lot }))
  const holds = Object.entries(row['holds']).map(([holdId, hold]: [string, any]) => ({ holdId, ...hold }))
  return { exists: true, lots: lots.sort(byKeys('expiryTime', 'lotId')), holds: holds.sort(byKeys('endTime', 'holdId')) }
}

/** The accounts with a lot that has expired or a hold that has ended at the time `now`. */
export const dueAccounts = (now: string): string[] =>
  [...expiringRows.all()]
    .filter(
      ([, row]) =>
        Object.values(row['lots']).some((lot: any) => lot.expiryTime <= now) ||
        Object.values(row['holds']).some((hold: any) => hold.endTime <= now),
    )
    .map(([accountId]) => accountId)
    .sort()

// One row for each program and month.

export const liabilityRows = new Rows()
const seenRows = new Rows()
const LIABILITY_START = { earned: 0, redeemed: 0, expired: 0, net: 0 }

const count = (row: Row, event: Message<any>) => {
  const data = event.data
  row['net'] += changes(event)[0]
  if (event.type === PointsEarned.type) row['earned'] += data.points
  else if (event.type === PointsAdjusted.type && data.points > 0) row['earned'] += data.points
  else if (event.type === PointsRedeemed.type) row['redeemed'] += data.points
  else if (event.type === RedemptionRefunded.type) row['redeemed'] -= data.points
  else if (event.type === PointsExpired.type || event.type === PointsForfeited.type) row['expired'] += data.points
}

export const liabilityView = applyEach(
  view({
    name: 'rewards_liability',
    reads: ['pointsAccount'],
    clear: () => {
      liabilityRows.clear()
      seenRows.clear()
    },
  }),
  KINDS.keys(),
  (event) =>
    seenRows.change(event.data.accountId, event, {}, () => {
      const key = `${programOf(event.data.accountId)}|${commandTime(event).slice(0, 7)}`
      liabilityRows.update(key, LIABILITY_START, (row) => count(row, event))
    }),
)

export const readLiability = (program: string): Row => {
  const months = [...liabilityRows.all()].filter(([key]) => key.startsWith(`${program}|`)).sort(([a], [b]) => (a < b ? -1 : 1))
  if (months.length === 0) return { exists: false }
  let outstanding = 0
  return {
    exists: true,
    months: months.map(([key, row]) => {
      outstanding += row['net']
      return { month: key.split('|')[1], earned: row['earned'], redeemed: row['redeemed'], expired: row['expired'], outstanding }
    }),
  }
}

export const VIEWS = [balancesView, statementView, expiringLotsView, liabilityView]

/** Removes the rows of each view. */
export function clearViews(): void {
  for (const rows of [balanceRows, statementRows, expiringRows, liabilityRows, seenRows]) rows.clear()
}

/** Reads a view by its name, for the scenarios and the HTTP routes of the demo. */
export const readView = (name: string, id: string): Row => {
  switch (name) {
    case 'rewards_balances':
      return readBalance(id)
    case 'rewards_statement':
      return readStatement(id)
    case 'rewards_expiring_lots':
      return readExpiringLots(id)
    case 'rewards_liability':
      return readLiability(id)
    default:
      throw new Error(`No view has the name ${name}`)
  }
}
