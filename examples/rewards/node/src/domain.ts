// The rewards registry of the demo (../../domain.md): the messages, the account and the
// transfer. Plain TypeScript on @ledger-ts/server: the Node server of the demo uses it, and the
// tests run it on the memory store.
import {
  command,
  defineProcess,
  entity,
  event,
  field,
  formatTime,
  handler,
  projection,
  type DataOf,
  type HandlerContext,
  type Message,
  type Policy,
} from '@ledger-ts/server'

/** The term of a lot that comes back from a refund after its expiry time. */
export const GRACE_DAYS = 30

/** A time in the form of the data: ISO 8601, UTC, with milliseconds. */
export const time = (value: Date | string): string => formatTime(value)

export const addDays = (value: string, days: number): string => time(new Date(new Date(value).getTime() + days * 86_400_000))

/** The program of an account ID `<member>+<program>`. */
export const programOf = (accountId: string): string => {
  const index = accountId.indexOf('+')
  return index < 0 ? '' : accountId.slice(index + 1)
}

// Values

const allocationFields = {
  lotId: field.string({ required: true }),
  points: field.integer({ default: 0 }),
  expiryTime: field.string(),
}
/** A part of a lot: in a hold, a redemption, a transfer or a new lot. */
export type Allocation = DataOf<typeof allocationFields>
const allocations = () => field.array(field.object('Allocation', allocationFields)({ required: true }), 'Allocation')
export const allocation = (lotId: string, points: number, expiryTime: string | null = null): Allocation => ({ lotId, points, expiryTime })
const copyAll = (items: Allocation[]): Allocation[] => items.map((item) => ({ ...item }))

const lotFields = {
  lotId: field.string({ required: true }),
  points: field.integer({ default: 0 }),
  remaining: field.integer({ default: 0 }),
  expired: field.integer({ default: 0 }),
  debtPaid: field.integer({ default: 0 }),
  earnedTime: field.string(),
  availableTime: field.string(),
  expiryTime: field.string(),
  source: field.string(),
  reversed: field.boolean({ default: false }),
}
/** The points of one earn, with their expiry time. */
export type Lot = DataOf<typeof lotFields>

export const hasExpired = (lot: Lot, now: string): boolean => (lot.expiryTime ?? '') <= now
export const isSpendable = (lot: Lot, now: string): boolean =>
  !lot.reversed && lot.remaining > 0 && (lot.availableTime ?? '') <= now && !hasExpired(lot, now)
const debitOrder = (a: Lot, b: Lot): number => {
  for (const key of ['expiryTime', 'earnedTime', 'lotId'] as const) {
    const left = a[key] ?? ''
    const right = b[key] ?? ''
    if (left !== right) return left < right ? -1 : 1
  }
  return 0
}
export const sortLots = (lots: Lot[]): Lot[] => [...lots].sort(debitOrder)

const holdFields = {
  holdId: field.string({ required: true }),
  points: field.integer({ default: 0 }),
  endTime: field.string(),
  allocations: allocations(),
}
export type Hold = DataOf<typeof holdFields>
const hasEnded = (hold: Hold, now: string): boolean => (hold.endTime ?? '') <= now

const redemptionFields = {
  redemptionId: field.string({ required: true }),
  points: field.integer({ default: 0 }),
  allocations: allocations(),
  refunded: field.boolean({ default: false }),
}
export type Redemption = DataOf<typeof redemptionFields>

const heldFields = { holdId: field.string({ required: true }), points: field.integer({ default: 0 }) }
/** The points of a lot in one hold, that a reversal takes. */
export type HeldPoints = DataOf<typeof heldFields>

// The events of an account

const accountId = () => field.string({ required: true })
const reason = () => field.string({ required: true })

export const AccountOpened = event('AccountOpened', { accountId: accountId(), program: field.string() })

export const PointsEarned = event('PointsEarned', {
  accountId: accountId(),
  reference: field.string({ required: true }),
  points: field.integer({ required: true }),
  debtPaid: field.integer({ default: 0 }),
  earnedTime: field.string(),
  availableTime: field.string(),
  expiryTime: field.string(),
  source: field.string(),
})

export const PointsRedeemed = event('PointsRedeemed', {
  accountId: accountId(),
  redemptionId: field.string({ required: true }),
  points: field.integer({ required: true }),
  allocations: allocations(),
  holdId: field.string(),
})

export const PointsReserved = event('PointsReserved', {
  accountId: accountId(),
  holdId: field.string({ required: true }),
  points: field.integer({ required: true }),
  allocations: allocations(),
  endTime: field.string(),
})

const holdReturn = {
  accountId: accountId(),
  holdId: field.string({ required: true }),
  points: field.integer({ required: true }),
  allocations: allocations(),
}
export const ReservationReleased = event('ReservationReleased', holdReturn)
export const HoldEnded = event('HoldEnded', holdReturn)

export const EarnReversed = event('EarnReversed', {
  accountId: accountId(),
  reference: field.string({ required: true }),
  points: field.integer({ required: true }),
  held: field.array(field.object('HeldPoints', heldFields)({ required: true }), 'HeldPoints'),
  debt: field.integer({ default: 0 }),
})
export const heldPoints = (reversed: Message<{ held: HeldPoints[] }>): number =>
  reversed.data.held.reduce((sum, item) => sum + item.points, 0)

export const RedemptionRefunded = event('RedemptionRefunded', {
  accountId: accountId(),
  redemptionId: field.string({ required: true }),
  points: field.integer({ required: true }),
  allocations: allocations(),
  newLots: allocations(),
  debtPaid: field.integer({ default: 0 }),
})

export const PointsAdjusted = event('PointsAdjusted', {
  accountId: accountId(),
  adjustmentId: field.string({ required: true }),
  points: field.integer({ required: true }),
  reasonCode: field.string(),
  expiryTime: field.string(),
  allocations: allocations(),
})

export const PointsExpired = event('PointsExpired', {
  accountId: accountId(),
  lotId: field.string({ required: true }),
  points: field.integer({ required: true }),
})

export const ExpiryExtended = event('ExpiryExtended', {
  accountId: accountId(),
  lotId: field.string({ required: true }),
  expiryTime: field.string({ required: true }),
})

export const AccountSuspended = event('AccountSuspended', { accountId: accountId() })
export const AccountReinstated = event('AccountReinstated', { accountId: accountId() })
export const AccountClosed = event('AccountClosed', { accountId: accountId() })
export const PointsForfeited = event('PointsForfeited', { accountId: accountId(), points: field.integer({ required: true }) })

export const TransferSent = event('TransferSent', {
  accountId: accountId(),
  transferId: field.string({ required: true }),
  points: field.integer({ required: true }),
  allocations: allocations(),
})

const transferLots = {
  accountId: accountId(),
  transferId: field.string({ required: true }),
  points: field.integer({ required: true }),
  lots: allocations(),
}
export const TransferReceived = event('TransferReceived', transferLots)
export const TransferReturned = event('TransferReturned', transferLots)

// Rejections. Each has a reason.

export const EarnRejected = event('EarnRejected', { accountId: accountId(), reference: field.string(), reason: reason() })
export const RedemptionRejected = event('RedemptionRejected', { accountId: accountId(), redemptionId: field.string(), reason: reason() })
export const ReservationRejected = event('ReservationRejected', { accountId: accountId(), holdId: field.string(), reason: reason() })
export const CaptureRejected = event('CaptureRejected', { accountId: accountId(), holdId: field.string(), reason: reason() })
export const ReversalRejected = event('ReversalRejected', { accountId: accountId(), reference: field.string(), reason: reason() })
export const RefundRejected = event('RefundRejected', { accountId: accountId(), redemptionId: field.string(), reason: reason() })
export const AdjustmentRejected = event('AdjustmentRejected', { accountId: accountId(), adjustmentId: field.string(), reason: reason() })
export const TransferDeclined = event('TransferDeclined', { accountId: accountId(), transferId: field.string(), reason: reason() })
export const TransferRefused = event('TransferRefused', {
  accountId: accountId(),
  transferId: field.string(),
  reason: reason(),
  lots: allocations(),
})

// The events of a transfer

export const TransferStarted = event('TransferStarted', {
  transferId: field.string({ required: true }),
  sourceId: field.string({ required: true }),
  targetId: field.string({ required: true }),
  points: field.integer({ required: true }),
})
export const TransferCompleted = event('TransferCompleted', { transferId: field.string({ required: true }) })
export const TransferFailed = event('TransferFailed', { transferId: field.string({ required: true }), reason: reason() })

// The commands of an account

const STATUS_REASONS = ['not_open', 'closed', 'suspended']

// The policies of the demo. A user is `{ id }`, and an admin has `admin: true`. Over HTTP, the ID
// of the account comes from the Scribe context `points_account`.

/** A user of the demo. */
export interface DemoUser {
  id: string
  admin?: boolean
}

/** The member of an account ID `<member>+<program>`. */
export const memberOf = (accountId: string): string => accountId.split('+')[0] ?? ''

export const isAdmin = (user: unknown): boolean => (user as DemoUser | null)?.admin === true

/**
 * The admin, or the member of the account in the context. The Scribe catalog asks with no
 * context: then any user can see the command. A run always has the context, because the account
 * is a need of the command.
 */
export const memberOrAdmin: Policy = (user, context) => {
  if (isAdmin(user)) return true
  if (user == null) return false
  const account = context['points_account']
  return account === undefined || memberOf(account) === (user as DemoUser).id
}
export const adminOnly: Policy = (user) => isAdmin(user)
/** A command that only a process or a clock sends. HTTP cannot send it. */
export const internalOnly: Policy = () => false

const onAccount = { category: 'pointsAccount', idField: 'accountId' } as const
const forMember = { ...onAccount, entityFrom: 'points_account', allowed: memberOrAdmin } as const
const forAdmin = { ...onAccount, entityFrom: 'points_account', allowed: adminOnly } as const
const internal = { ...onAccount, allowed: internalOnly } as const

export const OpenAccount = command('points.open_account', { accountId: accountId() }, { ...forMember, title: 'Open a points account' })

export const Earn = command(
  'points.earn',
  {
    accountId: accountId(),
    reference: field.string({ required: true }),
    points: field.integer({ required: true }),
    source: field.string({ required: true }),
    expiryTime: field.string({ required: true }),
    availableTime: field.string(),
  },
  {
    ...forMember,
    title: 'Earn points',
    mode: 'async',
    reserve: { category: 'earnReference', field: 'reference', rejection: EarnRejected },
    rejects: [{ event: EarnRejected, reasons: ['not_open', 'closed', 'invalid_points'] }],
  },
)

export const Redeem = command(
  'points.redeem',
  { accountId: accountId(), redemptionId: field.string({ required: true }), points: field.integer({ required: true }) },
  {
    ...forMember,
    title: 'Redeem points',
    rejects: [{ event: RedemptionRejected, reasons: [...STATUS_REASONS, 'invalid_points', 'duplicate_redemption', 'insufficient_points'] }],
  },
)

export const Reserve = command(
  'points.reserve',
  {
    accountId: accountId(),
    holdId: field.string({ required: true }),
    points: field.integer({ required: true }),
    endTime: field.string({ required: true }),
  },
  {
    ...forMember,
    title: 'Hold points',
    rejects: [{ event: ReservationRejected, reasons: [...STATUS_REASONS, 'invalid_points', 'duplicate_hold', 'insufficient_points'] }],
  },
)

export const Capture = command(
  'points.capture',
  { accountId: accountId(), holdId: field.string({ required: true }) },
  {
    ...forMember,
    title: 'Capture a hold',
    rejects: [{ event: CaptureRejected, reasons: ['not_open', 'closed', 'no_hold', 'hold_ended'] }],
  },
)

export const Release = command(
  'points.release',
  { accountId: accountId(), holdId: field.string({ required: true }) },
  { ...forMember, title: 'Release a hold' },
)

export const ReverseEarn = command(
  'points.reverse_earn',
  { accountId: accountId(), reference: field.string({ required: true }) },
  {
    ...forAdmin,
    title: 'Reverse an earn',
    mode: 'async',
    rejects: [{ event: ReversalRejected, reasons: ['not_open', 'closed', 'no_earn'] }],
  },
)

export const Refund = command(
  'points.refund',
  { accountId: accountId(), redemptionId: field.string({ required: true }) },
  {
    ...forAdmin,
    title: 'Refund a redemption',
    mode: 'async',
    rejects: [{ event: RefundRejected, reasons: ['not_open', 'closed', 'no_redemption', 'already_refunded'] }],
  },
)

export const Adjust = command(
  'points.adjust',
  {
    accountId: accountId(),
    adjustmentId: field.string({ required: true }),
    points: field.integer({ required: true }),
    reasonCode: field.string({ required: true }),
    expiryTime: field.string(),
  },
  {
    ...forAdmin,
    title: 'Adjust points',
    rejects: [
      { event: AdjustmentRejected, reasons: ['not_open', 'closed', 'invalid_points', 'duplicate_adjustment', 'insufficient_points'] },
    ],
  },
)

export const Expire = command('points.expire', { accountId: accountId() }, { ...internal, mode: 'async' })
export const ExtendExpiry = command(
  'points.extend_expiry',
  { accountId: accountId(), expiryTime: field.string({ required: true }) },
  { ...forAdmin, title: 'Extend the expiry of the lots', mode: 'async' },
)
export const SuspendAccount = command('points.suspend_account', { accountId: accountId() }, { ...forAdmin, title: 'Suspend an account' })
export const ReinstateAccount = command(
  'points.reinstate_account',
  { accountId: accountId() },
  { ...forAdmin, title: 'Reinstate an account' },
)
export const CloseAccount = command('points.close_account', { accountId: accountId() }, { ...forAdmin, title: 'Close an account' })

export const SendTransfer = command(
  'points.send_transfer',
  { accountId: accountId(), transferId: field.string({ required: true }), points: field.integer({ required: true }) },
  { ...internal, rejects: [{ event: TransferDeclined, reasons: [...STATUS_REASONS, 'insufficient_points'] }] },
)
export const ReceiveTransfer = command(
  'points.receive_transfer',
  { accountId: accountId(), transferId: field.string({ required: true }), lots: allocations() },
  { ...internal, rejects: [{ event: TransferRefused, reasons: ['not_open', 'closed'] }] },
)
export const ReturnTransfer = command(
  'points.return_transfer',
  { accountId: accountId(), transferId: field.string({ required: true }), lots: allocations() },
  internal,
)

// The commands of a transfer

const onTransfer = { category: 'pointsTransfer', idField: 'transferId' } as const
const transferInternal = { ...onTransfer, allowed: internalOnly } as const

export const Transfer = command(
  'points.transfer',
  {
    transferId: field.string({ required: true }),
    sourceId: field.string({ required: true }),
    targetId: field.string({ required: true }),
    points: field.integer({ required: true }),
  },
  {
    ...onTransfer,
    allowed: adminOnly,
    title: 'Transfer points',
    mode: 'async',
    rejects: [{ event: TransferFailed, reasons: ['invalid_points', 'same_account'] }],
  },
)
export const CompleteTransfer = command('points.complete_transfer', { transferId: field.string({ required: true }) }, transferInternal)
export const FailTransfer = command(
  'points.fail_transfer',
  { transferId: field.string({ required: true }), reason: reason() },
  transferInternal,
)

// The account

export const PointsAccount = entity(
  'PointsAccount',
  {
    id: field.string(),
    program: field.string(),
    status: field.string(),
    balance: field.integer({ default: 0 }),
    reserved: field.integer({ default: 0 }),
    debt: field.integer({ default: 0 }),
    lots: field.array(field.object('Lot', lotFields)({ required: true }), 'Lot'),
    holds: field.array(field.object('Hold', holdFields)({ required: true }), 'Hold'),
    redemptions: field.array(field.object('Redemption', redemptionFields)({ required: true }), 'Redemption'),
    adjustments: field.array(field.string({ required: true }), 'string'),
  },
  { snapshotEvery: 20 },
)
export type Account = ReturnType<typeof PointsAccount.create>

const findLot = (account: Account, lotId: string): Lot | undefined => account.lots.find((lot) => lot.lotId === lotId)
const findHold = (account: Account, holdId: string): Hold | undefined => account.holds.find((hold) => hold.holdId === holdId)
const findRedemption = (account: Account, id: string): Redemption | undefined =>
  account.redemptions.find((item) => item.redemptionId === id)
const lotOf = (account: Account, lotId: string): Lot => {
  const lot = findLot(account, lotId)
  if (!lot) throw new Error(`no lot ${lotId}`)
  return lot
}

/** The reason that the status gives for a rejection, or null. */
export const statusReason = (account: Account, suspended = true): string | null => {
  if (account.status === null) return 'not_open'
  if (account.status === 'closed') return 'closed'
  if (suspended && account.status === 'suspended') return 'suspended'
  return null
}

/** The allocations of `points`, in the debit order, from the lots that `usable` accepts. Null when the lots have less. */
export const allocate = (account: Account, points: number, usable: (lot: Lot) => boolean): Allocation[] | null => {
  let needed = points
  const result: Allocation[] = []
  for (const lot of sortLots(account.lots.filter(usable))) {
    if (needed === 0) break
    const take = Math.min(lot.remaining, needed)
    result.push(allocation(lot.lotId, take, lot.expiryTime))
    needed -= take
  }
  return needed === 0 ? result : null
}

const spendable = (account: Account, points: number, now: string) => allocate(account, points, (lot) => isSpendable(lot, now))

/** The allocations of an adjustment that takes points: also from a lot that is not available yet. */
const removable = (account: Account, points: number, now: string) =>
  allocate(account, points, (lot) => !lot.reversed && lot.remaining > 0 && !hasExpired(lot, now))

/** The points of a lot in each hold. */
const heldFrom = (account: Account, lotId: string): HeldPoints[] =>
  account.holds
    .map((hold) => ({
      holdId: hold.holdId,
      points: hold.allocations.filter((item) => item.lotId === lotId).reduce((sum, item) => sum + item.points, 0),
    }))
    .filter((held) => held.points > 0)

/** Allocations with the current expiry times of their lots. */
const current = (account: Account, items: Allocation[]): Allocation[] =>
  items.map((item) => allocation(item.lotId, item.points, findLot(account, item.lotId)?.expiryTime ?? item.expiryTime))

const sum = (items: { points: number }[]): number => items.reduce((total, item) => total + item.points, 0)

const take = (account: Account, items: Allocation[]) => {
  for (const item of items) lotOf(account, item.lotId).remaining -= item.points
}
const give = (account: Account, items: Allocation[]) => {
  for (const item of items) lotOf(account, item.lotId).remaining += item.points
}
const endHold = (account: Account, holdId: string, items: Allocation[], points: number) => {
  give(account, items)
  account.holds = account.holds.filter((hold) => hold.holdId !== holdId)
  account.reserved -= points
}
const addLot = (account: Account, item: Allocation, source: string, from: Message<any>) => {
  const commandTime = (from.metadata['commandTime'] as string | undefined) ?? null
  account.lots.push({
    lotId: item.lotId,
    points: item.points,
    remaining: item.points,
    expired: 0,
    debtPaid: 0,
    earnedTime: commandTime,
    availableTime: commandTime,
    expiryTime: item.expiryTime,
    source,
    reversed: false,
  })
}

export const accountProjection = projection(PointsAccount)
  .apply(AccountOpened, (account, opened) => {
    account.id = opened.data.accountId
    account.program = opened.data.program
    account.status = 'open'
  })
  .apply(PointsEarned, (account, earned) => {
    const { reference, points, debtPaid, earnedTime, availableTime, expiryTime, source } = earned.data
    const remaining = points - debtPaid
    account.lots.push({
      lotId: reference,
      points,
      remaining,
      expired: 0,
      debtPaid,
      earnedTime,
      availableTime,
      expiryTime,
      source,
      reversed: false,
    })
    account.debt -= debtPaid
    account.balance += remaining
  })
  .apply(PointsRedeemed, (account, redeemed) => {
    const { holdId, points, redemptionId } = redeemed.data
    if (holdId) {
      account.holds = account.holds.filter((hold) => hold.holdId !== holdId)
      account.reserved -= points
    } else {
      take(account, redeemed.data.allocations)
    }
    account.balance -= points
    account.redemptions.push({ redemptionId, points, allocations: copyAll(redeemed.data.allocations), refunded: false })
  })
  .apply(PointsReserved, (account, reserved) => {
    take(account, reserved.data.allocations)
    const { holdId, points, endTime } = reserved.data
    account.holds.push({ holdId, points, endTime, allocations: copyAll(reserved.data.allocations) })
    account.reserved += points
  })
  .apply(ReservationReleased, (account, released) =>
    endHold(account, released.data.holdId, released.data.allocations, released.data.points),
  )
  .apply(HoldEnded, (account, ended) => endHold(account, ended.data.holdId, ended.data.allocations, ended.data.points))
  .apply(EarnReversed, (account, reversed) => {
    const lot = lotOf(account, reversed.data.reference)
    lot.remaining -= reversed.data.points
    lot.reversed = true
    for (const held of reversed.data.held) {
      const hold = findHold(account, held.holdId)!
      hold.points -= held.points
      hold.allocations = hold.allocations.filter((item) => item.lotId !== lot.lotId)
    }
    const fromHolds = heldPoints(reversed)
    account.reserved -= fromHolds
    account.balance -= reversed.data.points + fromHolds
    account.debt += reversed.data.debt
  })
  .apply(RedemptionRefunded, (account, refunded) => {
    give(account, refunded.data.allocations)
    for (const item of refunded.data.newLots) addLot(account, item, 'refund', refunded)
    findRedemption(account, refunded.data.redemptionId)!.refunded = true
    account.debt -= refunded.data.debtPaid
    account.balance += refunded.data.points - refunded.data.debtPaid
  })
  .apply(PointsAdjusted, (account, adjusted) => {
    const { adjustmentId, points, expiryTime } = adjusted.data
    if (points > 0) addLot(account, allocation(adjustmentId, points, expiryTime), 'adjustment', adjusted)
    else take(account, adjusted.data.allocations)
    account.adjustments.push(adjustmentId)
    account.balance += points
  })
  .apply(PointsExpired, (account, expired) => {
    const lot = lotOf(account, expired.data.lotId)
    lot.remaining -= expired.data.points
    lot.expired += expired.data.points
    account.balance -= expired.data.points
  })
  .apply(ExpiryExtended, (account, extended) => {
    lotOf(account, extended.data.lotId).expiryTime = extended.data.expiryTime
    for (const hold of account.holds) {
      for (const item of hold.allocations) if (item.lotId === extended.data.lotId) item.expiryTime = extended.data.expiryTime
    }
  })
  .apply(AccountSuspended, (account) => {
    account.status = 'suspended'
  })
  .apply(AccountReinstated, (account) => {
    account.status = 'open'
  })
  .apply(AccountClosed, (account) => {
    account.status = 'closed'
  })
  .apply(PointsForfeited, (account, forfeited) => {
    for (const lot of account.lots) lot.remaining = 0
    account.holds = []
    account.reserved = 0
    account.balance -= forfeited.data.points
  })
  .apply(TransferSent, (account, sent) => {
    take(account, sent.data.allocations)
    account.balance -= sent.data.points
  })
  .apply(TransferReceived, (account, received) => {
    for (const item of received.data.lots) addLot(account, item, 'transfer', received)
    account.balance += received.data.points
  })
  .apply(TransferReturned, (account, returned) => {
    for (const item of returned.data.lots) addLot(account, item, 'transfer', returned)
    account.balance += returned.data.points
  })

/** The time of the command, in the form of the data. */
const nowOf = (h: HandlerContext): string => time(h.time)

const refund = (command: Message<{ redemptionId: string }>, account: Account, redemption: Redemption, now: string) => {
  let debt = account.debt
  let debtPaid = 0
  const back: Allocation[] = []
  const newLots: Allocation[] = []
  for (const item of redemption.allocations) {
    const lot = lotOf(account, item.lotId)
    let points = item.points
    const grace = () => allocation(`${item.lotId}/refund/${redemption.redemptionId}`, points, addDays(now, GRACE_DAYS))
    if (lot.reversed) {
      const pay = Math.min(points, debt)
      debt -= pay
      debtPaid += pay
      points -= pay
      if (points > 0) newLots.push(grace())
    } else if (hasExpired(lot, now)) {
      newLots.push(grace())
    } else {
      back.push(allocation(lot.lotId, points, lot.expiryTime))
    }
  }
  return RedemptionRefunded.follow(command, { points: redemption.points, allocations: back, newLots, debtPaid })
}

type Adjustment = { adjustmentId: string; points: number; expiryTime: string | null }

/** The reason that the values of an adjustment give for a rejection, or null. */
const adjustmentReason = (command: Message<Adjustment>, account: Account): string | null => {
  const { points, adjustmentId, expiryTime } = command.data
  if (points === 0 || (points > 0 && expiryTime === null)) return 'invalid_points'
  if (account.adjustments.includes(adjustmentId) || findLot(account, adjustmentId)) return 'duplicate_adjustment'
  return null
}

/** Ends each hold whose time is over. Gives the points that go back to each lot. */
const endHolds = (command: Message<{ accountId: string }>, account: Account, h: HandlerContext): Map<string, number> => {
  const now = nowOf(h)
  const returned = new Map<string, number>()
  for (const hold of account.holds.filter((item) => hasEnded(item, now))) {
    for (const item of hold.allocations) returned.set(item.lotId, (returned.get(item.lotId) ?? 0) + item.points)
    h.write(HoldEnded.follow(command, { holdId: hold.holdId, points: hold.points, allocations: current(account, hold.allocations) }))
  }
  return returned
}

export const accountHandler = handler({ category: 'pointsAccount', projection: accountProjection })
  .handle(OpenAccount, (command, account, h) => {
    if (account.status === null) h.write(AccountOpened.follow(command, { program: programOf(command.data.accountId) }))
  })
  .handle(Earn, (command, account, h) => {
    let reason = statusReason(account, false)
    if (!reason && command.data.points <= 0) reason = 'invalid_points'
    if (reason) return void h.reject(EarnRejected, command, { reason })
    const now = nowOf(h)
    h.write(
      PointsEarned.follow(command, {
        debtPaid: Math.min(command.data.points, account.debt),
        earnedTime: now,
        availableTime: time(command.data.availableTime ?? now),
        expiryTime: time(command.data.expiryTime),
      }),
    )
  })
  .handle(Redeem, (command, account, h) => {
    let reason = statusReason(account)
    let items: Allocation[] | null = null
    if (!reason && command.data.points <= 0) reason = 'invalid_points'
    if (!reason && findRedemption(account, command.data.redemptionId)) reason = 'duplicate_redemption'
    if (!reason) {
      items = spendable(account, command.data.points, nowOf(h))
      if (!items) reason = 'insufficient_points'
    }
    if (reason) return void h.reject(RedemptionRejected, command, { reason })
    h.write(PointsRedeemed.follow(command, { allocations: items! }))
  })
  .handle(Reserve, (command, account, h) => {
    let reason = statusReason(account)
    let items: Allocation[] | null = null
    if (!reason && command.data.points <= 0) reason = 'invalid_points'
    if (!reason && (findHold(account, command.data.holdId) || findRedemption(account, command.data.holdId))) reason = 'duplicate_hold'
    if (!reason) {
      items = spendable(account, command.data.points, nowOf(h))
      if (!items) reason = 'insufficient_points'
    }
    if (reason) return void h.reject(ReservationRejected, command, { reason })
    h.write(PointsReserved.follow(command, { allocations: items!, endTime: time(command.data.endTime) }))
  })
  .handle(Capture, (command, account, h) => {
    const hold = findHold(account, command.data.holdId)
    let reason = statusReason(account, false)
    if (!reason && !hold) reason = 'no_hold'
    if (!reason && hold && hasEnded(hold, nowOf(h))) reason = 'hold_ended'
    if (reason || !hold) return void h.reject(CaptureRejected, command, { reason: reason ?? 'no_hold' })
    h.write(
      PointsRedeemed.follow(command, { redemptionId: hold.holdId, points: hold.points, allocations: current(account, hold.allocations) }),
    )
  })
  .handle(Release, (command, account, h) => {
    const hold = findHold(account, command.data.holdId)
    if (hold) h.write(ReservationReleased.follow(command, { points: hold.points, allocations: current(account, hold.allocations) }))
  })
  .handle(ReverseEarn, (command, account, h) => {
    const lot = findLot(account, command.data.reference)
    let reason = statusReason(account, false)
    if (!reason && (!lot || lot.reversed)) reason = 'no_earn'
    if (reason || !lot) return void h.reject(ReversalRejected, command, { reason: reason ?? 'no_earn' })
    const held = heldFrom(account, lot.lotId)
    const debt = lot.points - lot.remaining - sum(held) - lot.expired
    h.write(EarnReversed.follow(command, { points: lot.remaining, held, debt }))
  })
  .handle(Refund, (command, account, h) => {
    const redemption = findRedemption(account, command.data.redemptionId)
    let reason = statusReason(account, false)
    if (!reason && !redemption) reason = 'no_redemption'
    if (!reason && redemption?.refunded) reason = 'already_refunded'
    if (reason || !redemption) return void h.reject(RefundRejected, command, { reason: reason ?? 'no_redemption' })
    h.write(refund(command, account, redemption, nowOf(h)))
  })
  .handle(Adjust, (command, account, h) => {
    const { points, expiryTime } = command.data
    let reason = statusReason(account, false) ?? adjustmentReason(command, account)
    let items: Allocation[] | null = []
    if (!reason && points < 0) {
      items = removable(account, -points, nowOf(h))
      if (!items) reason = 'insufficient_points'
    }
    if (reason) return void h.reject(AdjustmentRejected, command, { reason })
    h.write(PointsAdjusted.follow(command, { expiryTime: points > 0 ? time(expiryTime!) : null, allocations: items ?? [] }))
  })
  .handle(Expire, (command, account, h) => {
    if (account.status === null || account.status === 'closed') return
    const now = nowOf(h)
    const returned = endHolds(command, account, h)
    for (const lot of account.lots) {
      const points = lot.remaining + (returned.get(lot.lotId) ?? 0)
      if (!lot.reversed && points > 0 && hasExpired(lot, now)) h.write(PointsExpired.follow(command, { lotId: lot.lotId, points }))
    }
  })
  .handle(ExtendExpiry, (command, account, h) => {
    const now = nowOf(h)
    const expiryTime = time(command.data.expiryTime)
    for (const lot of account.lots) {
      const hasPoints = lot.remaining > 0 || heldFrom(account, lot.lotId).length > 0
      if (lot.reversed || !hasPoints || hasExpired(lot, now) || (lot.expiryTime ?? '') >= expiryTime) continue
      h.write(ExpiryExtended.follow(command, { lotId: lot.lotId, expiryTime }))
    }
  })
  .handle(SuspendAccount, (command, account, h) => {
    if (account.status === 'open') h.write(AccountSuspended.follow(command))
  })
  .handle(ReinstateAccount, (command, account, h) => {
    if (account.status === 'suspended') h.write(AccountReinstated.follow(command))
  })
  .handle(CloseAccount, (command, account, h) => {
    if (account.status !== 'open' && account.status !== 'suspended') return
    h.write(AccountClosed.follow(command))
    if (account.balance > 0) h.write(PointsForfeited.follow(command, { points: account.balance }))
  })
  .handle(SendTransfer, (command, account, h) => {
    let reason = statusReason(account)
    let items: Allocation[] | null = null
    if (!reason) {
      items = spendable(account, command.data.points, nowOf(h))
      if (!items) reason = 'insufficient_points'
    }
    if (reason) return void h.reject(TransferDeclined, command, { reason })
    h.write(TransferSent.follow(command, { allocations: items! }))
  })
  .handle(ReceiveTransfer, (command, account, h) => {
    const reason = statusReason(account, false)
    if (reason) return void h.reject(TransferRefused, command, { reason })
    const lots = command.data.lots.map((lot) => allocation(`${command.data.transferId}/${lot.lotId}`, lot.points, lot.expiryTime))
    h.write(TransferReceived.follow(command, { points: sum(lots), lots }))
  })
  .handle(ReturnTransfer, (command, account, h) => {
    const lots = command.data.lots.map((lot) => allocation(`${command.data.transferId}/return/${lot.lotId}`, lot.points, lot.expiryTime))
    const points = sum(lots)
    h.write(TransferReturned.follow(command, { points, lots }))
    if (account.status === 'closed' && points > 0) h.write(PointsForfeited.follow(command, { points }))
  })

// The transfer

export const PointsTransfer = entity('PointsTransfer', {
  id: field.string(),
  sourceId: field.string(),
  targetId: field.string(),
  points: field.integer({ default: 0 }),
  status: field.string(),
  reason: field.string(),
})
type TransferState = ReturnType<typeof PointsTransfer.create>

export const transferProjection = projection(PointsTransfer)
  .apply(TransferStarted, (transfer, started) => {
    transfer.id = started.data.transferId
    transfer.sourceId = started.data.sourceId
    transfer.targetId = started.data.targetId
    transfer.points = started.data.points
    transfer.status = 'started'
  })
  .apply(TransferCompleted, (transfer) => {
    transfer.status = 'completed'
  })
  .apply(TransferFailed, (transfer, failed) => {
    if (transfer.status !== 'started') return
    transfer.status = 'failed'
    transfer.reason = failed.data.reason
  })

export const transferHandler = handler({ category: 'pointsTransfer', projection: transferProjection })
  .handle(Transfer, (command, transfer, h) => {
    if (transfer.status !== null) return
    const { points, sourceId, targetId } = command.data
    const reason = points <= 0 ? 'invalid_points' : sourceId === targetId ? 'same_account' : null
    if (reason) return void h.reject(TransferFailed, command, { reason })
    h.write(TransferStarted.follow(command))
  })
  .handle(CompleteTransfer, (command, transfer, h) => {
    if (transfer.status === 'started') h.write(TransferCompleted.follow(command))
  })
  .handle(FailTransfer, (command, transfer, h) => {
    if (transfer.status === 'started') h.write(TransferFailed.follow(command))
  })

/** Moves the points of a transfer: from the source, to the target, and back when the target refuses them. */
export const transferProcess = defineProcess({
  name: 'rewards_transfer',
  reads: ['pointsTransfer', { category: 'pointsAccount', correlation: 'pointsTransfer' }],
})
  .on(TransferStarted, (started, p) =>
    p.sendCommand(
      SendTransfer.create({ accountId: started.data.sourceId, transferId: started.data.transferId, points: started.data.points }),
    ),
  )
  .on(TransferSent, async (sent, p) => {
    const transfer = await p.fetch<TransferState>('pointsTransfer', p.correlationId)
    await p.sendCommand(ReceiveTransfer.create({ accountId: transfer.targetId!, transferId: transfer.id!, lots: sent.data.allocations }))
  })
  .on(TransferDeclined, (declined, p) => p.sendCommand(FailTransfer.create({ transferId: p.correlationId, reason: declined.data.reason })))
  .on(TransferReceived, (_received, p) => p.sendCommand(CompleteTransfer.create({ transferId: p.correlationId })))
  .on(TransferRefused, async (refused, p) => {
    const transfer = await p.fetch<TransferState>('pointsTransfer', p.correlationId)
    await p.sendCommand(ReturnTransfer.create({ accountId: transfer.sourceId!, transferId: transfer.id!, lots: refused.data.lots }))
    await p.sendCommand(FailTransfer.create({ transferId: transfer.id!, reason: refused.data.reason }))
  })
