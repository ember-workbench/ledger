// A small points domain for the Scribe tests. It is not the demo.
import { command, entity, event, field, handler, presenter, projection } from '../../src/index.js'

export const PointsAccount = entity('PointsAccount', {
  id: field.string(),
  owner: field.string(),
  balance: field.integer({ default: 0 }),
  status: field.string(),
})
type State = ReturnType<typeof PointsAccount.create>

export const Opened = event('points.opened', { accountId: field.string({ required: true }), owner: field.string({ required: true }) })
export const Credited = event('points.credited', {
  accountId: field.string({ required: true }),
  creditId: field.string({ required: true }),
  points: field.integer({ required: true }),
})
export const Debited = event('points.debited', {
  accountId: field.string({ required: true }),
  debitId: field.string({ required: true }),
  points: field.integer({ required: true }),
})
export const CreditRejected = event('points.credit_rejected', {
  accountId: field.string(),
  creditId: field.string(),
  points: field.integer(),
  reason: field.string({ required: true }),
})
export const DebitRejected = event('points.debit_rejected', {
  accountId: field.string(),
  debitId: field.string(),
  points: field.integer(),
  reason: field.string({ required: true }),
})

export const Open = command(
  'points.open',
  { accountId: field.string({ required: true }), owner: field.string({ required: true }) },
  { idField: 'accountId', title: 'Open a points account', allowed: (user) => user != null },
)
export const Credit = command(
  'points.credit',
  { accountId: field.string({ required: true }), creditId: field.string({ required: true }), points: field.integer({ required: true }) },
  {
    idField: 'accountId',
    title: 'Credit points',
    entityFrom: 'points_account',
    reserve: { category: 'creditReference', field: 'creditId', rejection: CreditRejected },
    rejects: [{ event: CreditRejected, reasons: ['not_open'] }],
  },
)
export const Debit = command(
  'points.debit',
  { accountId: field.string({ required: true }), debitId: field.string({ required: true }), points: field.integer({ required: true }) },
  {
    idField: 'accountId',
    title: 'Debit points',
    entityFrom: 'points_account',
    mode: 'async',
    rejects: [{ event: DebitRejected, reasons: ['not_open', 'insufficient_points'] }],
  },
)

export const pointsProjection = projection(PointsAccount)
  .apply(Opened, (account, opened) => {
    account.id = opened.data.accountId
    account.owner = opened.data.owner
    account.status = 'open'
  })
  .apply(Credited, (account, credited) => {
    account.balance += credited.data.points
  })
  .apply(Debited, (account, debited) => {
    account.balance -= debited.data.points
  })

export const pointsHandler = handler({ category: 'points', projection: pointsProjection })
  .handle(Open, (command, _account, h) => {
    h.write(Opened.follow(command))
  })
  .handle(Credit, (command, account, h) => {
    if (account.status !== 'open') return void h.reject(CreditRejected, command, { reason: 'not_open' })
    h.write(Credited.follow(command))
  })
  .handle(Debit, (command, account, h) => {
    if (account.status !== 'open') return void h.reject(DebitRejected, command, { reason: 'not_open' })
    if (account.balance < command.data.points) return void h.reject(DebitRejected, command, { reason: 'insufficient_points' })
    h.write(Debited.follow(command))
  })

export const pointsPresenter = presenter<State>({
  name: 'points_account',
  category: 'points',
  fields: { balance: 'integer', status: 'string' },
  allowed: (user) => (user as { id?: string } | null)?.id === 'alice',
  present: (account) => ({ balance: account.balance, status: account.status }),
})
