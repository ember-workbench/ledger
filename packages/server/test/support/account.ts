// The account fixture of the runtime suite (conformance/runtime/fixture.md).
import {
  command,
  defineClock,
  defineProcess,
  entity,
  event,
  field,
  handler,
  presenter,
  projection,
  Runtime,
  view,
  type Message,
  type MessageStore,
  type RuntimeOptions,
} from '../../src/index.js'

export const Account = entity(
  'Account',
  {
    id: field.string(),
    customerId: field.string(),
    balance: field.integer({ default: 0 }),
    status: field.string(),
  },
  { schemaVersion: 1, snapshotEvery: 10 },
)

export const AccountOpened = event('AccountOpened', {
  accountId: field.string({ required: true }),
  customerId: field.string({ required: true }),
})

export const Deposited = event(
  'Deposited',
  {
    accountId: field.string({ required: true }),
    depositId: field.string({ required: true }),
    amount: field.integer({ required: true }),
  },
  { schemaVersion: 2, upcast: { 1: ({ value, ...data }) => ({ ...data, amount: value }) } },
)

export const Withdrawn = event('Withdrawn', {
  accountId: field.string({ required: true }),
  withdrawalId: field.string({ required: true }),
  amount: field.integer({ required: true }),
})

export const AccountClosed = event('AccountClosed', { accountId: field.string({ required: true }) })

export const OpenRejected = event('OpenRejected', {
  accountId: field.string(),
  customerId: field.string(),
  reason: field.string({ required: true }),
})

export const DepositRejected = event('DepositRejected', {
  accountId: field.string(),
  depositId: field.string(),
  amount: field.integer(),
  reason: field.string({ required: true }),
})

export const WithdrawalRejected = event('WithdrawalRejected', {
  accountId: field.string(),
  withdrawalId: field.string(),
  amount: field.integer(),
  reason: field.string({ required: true }),
})

export const CloseRejected = event('CloseRejected', {
  accountId: field.string(),
  reason: field.string({ required: true }),
})

export const Open = command(
  'account.open',
  { accountId: field.string({ required: true }), customerId: field.string({ required: true }) },
  { idField: 'accountId', rejects: [{ event: OpenRejected, reasons: ['already_open'] }] },
)

export const Deposit = command(
  'account.deposit',
  {
    accountId: field.string({ required: true }),
    depositId: field.string({ required: true }),
    amount: field.integer({ required: true }),
  },
  {
    idField: 'accountId',
    reserve: { category: 'depositReference', field: 'depositId', rejection: DepositRejected },
    rejects: [{ event: DepositRejected, reasons: ['not_open'] }],
  },
)

export const Withdraw = command(
  'account.withdraw',
  {
    accountId: field.string({ required: true }),
    withdrawalId: field.string({ required: true }),
    amount: field.integer({ required: true }),
  },
  { idField: 'accountId', rejects: [{ event: WithdrawalRejected, reasons: ['not_open', 'insufficient_funds'] }] },
)

export const Close = command(
  'account.close',
  { accountId: field.string({ required: true }) },
  { idField: 'accountId', rejects: [{ event: CloseRejected, reasons: ['not_open', 'balance_not_zero'] }] },
)

export const Touch = command('account.touch', { accountId: field.string({ required: true }) }, { idField: 'accountId' })

type AccountState = ReturnType<typeof Account.create>
const isOpen = (account: AccountState) => account.status === 'open'

export const accountProjection = projection(Account)
  .apply(AccountOpened, (account, opened) => {
    account.id = opened.data.accountId
    account.customerId = opened.data.customerId
    account.status = 'open'
  })
  .apply(Deposited, (account, deposited) => {
    account.balance += deposited.data.amount
  })
  .apply(Withdrawn, (account, withdrawn) => {
    account.balance -= withdrawn.data.amount
  })
  .apply(AccountClosed, (account) => {
    account.status = 'closed'
  })

export const accountHandler = handler({ category: 'account', projection: accountProjection })
  .handle(Open, (command, account, h) => {
    if (account.status !== null) return void h.reject(OpenRejected, command, { reason: 'already_open' })
    h.write(AccountOpened.follow(command))
  })
  .handle(Deposit, (command, account, h) => {
    if (!isOpen(account)) return void h.reject(DepositRejected, command, { reason: 'not_open' })
    h.write(Deposited.follow(command))
  })
  .handle(Withdraw, (command, account, h) => {
    if (!isOpen(account)) return void h.reject(WithdrawalRejected, command, { reason: 'not_open' })
    if (account.balance < command.data.amount) return void h.reject(WithdrawalRejected, command, { reason: 'insufficient_funds' })
    h.write(Withdrawn.follow(command))
  })
  .handle(Close, (command, account, h) => {
    if (!isOpen(account)) return void h.reject(CloseRejected, command, { reason: 'not_open' })
    if (account.balance !== 0) return void h.reject(CloseRejected, command, { reason: 'balance_not_zero' })
    h.write(AccountClosed.follow(command))
  })
  .handle(Touch, () => undefined)

export const accountPresenter = presenter<AccountState>({
  name: 'account',
  category: 'account',
  fields: { balance: 'integer', status: 'string' },
  present: (account) => ({ balance: account.balance, status: account.status }),
})

// The transfer component

export const Transfer = entity('Transfer', {
  id: field.string(),
  sourceId: field.string(),
  targetId: field.string(),
  amount: field.integer({ default: 0 }),
  status: field.string(),
  reason: field.string(),
})

export const TransferStarted = event('TransferStarted', {
  transferId: field.string({ required: true }),
  sourceId: field.string({ required: true }),
  targetId: field.string({ required: true }),
  amount: field.integer({ required: true }),
})

export const TransferCompleted = event('TransferCompleted', { transferId: field.string({ required: true }) })

export const TransferFailed = event('TransferFailed', {
  transferId: field.string({ required: true }),
  reason: field.string({ required: true }),
})

export const StartTransfer = command(
  'transfer.start',
  {
    transferId: field.string({ required: true }),
    sourceId: field.string({ required: true }),
    targetId: field.string({ required: true }),
    amount: field.integer({ required: true }),
  },
  { idField: 'transferId' },
)

export const CompleteTransfer = command('transfer.complete', { transferId: field.string({ required: true }) }, { idField: 'transferId' })

export const FailTransfer = command(
  'transfer.fail',
  { transferId: field.string({ required: true }), reason: field.string({ required: true }) },
  { idField: 'transferId' },
)

export const transferProjection = projection(Transfer)
  .apply(TransferStarted, (transfer, started) => {
    transfer.id = started.data.transferId
    transfer.sourceId = started.data.sourceId
    transfer.targetId = started.data.targetId
    transfer.amount = started.data.amount
    transfer.status = 'started'
  })
  .apply(TransferCompleted, (transfer) => {
    transfer.status = 'completed'
  })
  .apply(TransferFailed, (transfer, failed) => {
    transfer.status = 'failed'
    transfer.reason = failed.data.reason
  })

export const transferHandler = handler({ category: 'transfer', projection: transferProjection })
  .handle(StartTransfer, (command, transfer, h) => {
    if (transfer.status === null) h.write(TransferStarted.follow(command))
  })
  .handle(CompleteTransfer, (command, transfer, h) => {
    if (transfer.status === 'started') h.write(TransferCompleted.follow(command))
  })
  .handle(FailTransfer, (command, transfer, h) => {
    if (transfer.status === 'started') h.write(TransferFailed.follow(command))
  })

// The views. The rows are in memory.

type Row = Record<string, any>

class Rows {
  readonly #rows = new Map<string, Row>()

  clear(): void {
    this.#rows.clear()
  }

  read(id: string): Row {
    const row = this.#rows.get(id)
    return row ? { ...row, exists: true } : { exists: false }
  }

  all(): Map<string, Row> {
    return new Map([...this.#rows].map(([id, row]) => [id, { ...row }]))
  }

  /** Changes a row with the event, unless the row has the event already. */
  change(id: string, event: Message<any>, change: (row: Row) => void, start?: Row): void {
    let row = this.#rows.get(id)
    if (!row && start) {
      row = { ...start }
      this.#rows.set(id, row)
    }
    if (!row || row['version'] >= (event.position ?? 0)) return
    change(row)
    row['version'] = event.position
  }
}

export const balanceRows = new Rows()
export const activityRows = new Rows()

export const accountBalances = view({ name: 'account_balances', reads: ['account'], mode: 'inline', clear: () => balanceRows.clear() })
  .apply(AccountOpened, (opened) => balanceRows.change(opened.data.accountId, opened, () => undefined, { balance: 0, status: 'open', version: -1 }))
  .apply(Deposited, (deposited) => {
    if (deposited.data.amount === 13) throw new Error('The view fails on a deposit of 13')
    balanceRows.change(deposited.data.accountId, deposited, (row) => {
      row['balance'] += deposited.data.amount
    })
  })
  .apply(Withdrawn, (withdrawn) =>
    balanceRows.change(withdrawn.data.accountId, withdrawn, (row) => {
      row['balance'] -= withdrawn.data.amount
    }),
  )
  .apply(AccountClosed, (closed) =>
    balanceRows.change(closed.data.accountId, closed, (row) => {
      row['status'] = 'closed'
    }),
  )

const ACTIVITY_START = { deposits: 0, withdrawals: 0, version: -1 }

export const accountActivity = view({ name: 'account_activity', reads: ['account'], clear: () => activityRows.clear() })
  .apply(Deposited, (deposited) =>
    activityRows.change(deposited.data.accountId, deposited, (row) => void (row['deposits'] += 1), ACTIVITY_START),
  )
  .apply(Withdrawn, (withdrawn) =>
    activityRows.change(withdrawn.data.accountId, withdrawn, (row) => void (row['withdrawals'] += 1), ACTIVITY_START),
  )

export const readView = (name: string, id: string): Row => (name === 'account_balances' ? balanceRows : activityRows).read(id)

// The process

type TransferState = ReturnType<typeof Transfer.create>

export const transferProcess = defineProcess({ name: 'transfer', reads: ['transfer', { category: 'account', correlation: 'transfer' }] })
  .on(TransferStarted, (started, p) =>
    p.sendCommand(Withdraw.create({ accountId: started.data.sourceId, withdrawalId: started.data.transferId, amount: started.data.amount })),
  )
  .on(Withdrawn, async (withdrawn, p) => {
    const transfer = await p.fetch<TransferState>('transfer', p.correlationId)
    await p.sendCommand(Deposit.create({ accountId: transfer.targetId!, depositId: transfer.id!, amount: withdrawn.data.amount }))
  })
  .on(WithdrawalRejected, (rejected, p) => p.sendCommand(FailTransfer.create({ transferId: p.correlationId, reason: rejected.data.reason })))
  .on(Deposited, async (deposited, p) => {
    if (deposited.data.depositId === p.correlationId) await p.sendCommand(CompleteTransfer.create({ transferId: p.correlationId }))
  })
  .on(DepositRejected, async (rejected, p) => {
    if (rejected.data.depositId !== p.correlationId) return
    const transfer = await p.fetch<TransferState>('transfer', p.correlationId)
    await p.sendCommand(Deposit.create({ accountId: transfer.sourceId!, depositId: `${transfer.id}+refund`, amount: transfer.amount }))
    await p.sendCommand(FailTransfer.create({ transferId: transfer.id!, reason: rejected.data.reason }))
  })

// The clock

export const touchClock = defineClock({
  name: 'touch',
  every: 60,
  tick: async (_now, c) => {
    const open = [...balanceRows.all()].filter(([, row]) => row['status'] === 'open').map(([id]) => id).sort()
    for (const accountId of open) await c.sendCommand(Touch.create({ accountId }))
  },
})

/** A runtime with empty views. */
export const accountRuntime = (messageStore: MessageStore, options: Partial<RuntimeOptions> = {}) => {
  balanceRows.clear()
  activityRows.clear()
  return new Runtime({
    messageStore,
    handlers: [accountHandler, transferHandler],
    presenters: [accountPresenter],
    views: [accountBalances, accountActivity],
    processes: [transferProcess],
    clocks: [touchClock],
    ...options,
  })
}
