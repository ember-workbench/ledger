// The account fixture of the runtime suite (conformance/runtime/fixture.md).
import {
  command,
  entity,
  event,
  field,
  handler,
  presenter,
  projection,
  Runtime,
  type MessageStore,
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

export const accountRuntime = (messageStore: MessageStore) =>
  new Runtime({ messageStore, handlers: [accountHandler], presenters: [accountPresenter] })
