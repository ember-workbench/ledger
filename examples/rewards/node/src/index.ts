// The expiry clock, the presenter and the runtime of the rewards registry.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineClock, presenter, Runtime, type MessageStore, type PresenterPolicy, type RuntimeOptions } from '@ledger-ts/server'
import { parse } from 'yaml'
import {
  accountHandler,
  Expire,
  hasExpired,
  isSpendable,
  sortLots,
  time,
  transferHandler,
  transferProcess,
  type Account,
} from './domain.js'
import { clearViews, dueAccounts, VIEWS } from './views.js'

export * from './domain.js'
export * from './views.js'

/**
 * Each 5 minutes: sends points.expire to each account with a lot that has expired or a hold that
 * has ended. The handler decides, so a late run or a second run changes nothing.
 */
export const expiryClock = defineClock({
  name: 'rewards_expiry',
  every: 300,
  tick: async (now, c) => {
    for (const accountId of dueAccounts(time(now))) await c.sendCommand(Expire.create({ accountId }))
  },
})

/** What the wallet shows: the points at the time `at`, and the lots that expire first. */
export const accountPresenter = (allowed?: PresenterPolicy) =>
  presenter<Account>({
    name: 'points_account',
    category: 'pointsAccount',
    fields: {
      status: 'string',
      balance: 'integer',
      available: 'integer',
      pending: 'integer',
      reserved: 'integer',
      debt: 'integer',
      lots: 'json',
    },
    ...(allowed ? { allowed } : {}),
    present: (account, at) => {
      const now = time(at)
      const live = account.lots.filter((lot) => lot.remaining > 0 && !lot.reversed && !hasExpired(lot, now))
      const total = (lots: typeof live) => lots.reduce((sum, lot) => sum + lot.remaining, 0)
      return {
        status: account.status,
        balance: account.balance,
        available: total(live.filter((lot) => isSpendable(lot, now))),
        pending: total(live.filter((lot) => !isSpendable(lot, now))),
        reserved: account.reserved,
        debt: account.debt,
        lots: sortLots(live).map((lot) => ({
          lotId: lot.lotId,
          points: lot.remaining,
          availableTime: lot.availableTime,
          expiryTime: lot.expiryTime,
        })),
      }
    },
  })

export interface RewardsOptions extends Partial<Omit<RuntimeOptions, 'messageStore'>> {
  allowed?: PresenterPolicy
}

/** A runtime of the rewards registry, with empty views. */
export function rewardsRuntime(messageStore: MessageStore, options: RewardsOptions = {}): Runtime {
  const { allowed, ...rest } = options
  clearViews()
  return new Runtime({
    messageStore,
    handlers: [accountHandler, transferHandler],
    presenters: [accountPresenter(allowed)],
    views: VIEWS,
    processes: [transferProcess],
    clocks: [expiryClock],
    ...rest,
  })
}

/** The scenarios of the demo, next to this package or in the repository. */
export function scenariosDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    const candidate = join(dir, 'scenarios')
    try {
      if (statSync(candidate).isDirectory()) return candidate
    } catch {
      // Not here: look in the parent.
    }
    const parent = dirname(dir)
    if (parent === dir) throw new Error('No scenarios directory was found')
    dir = parent
  }
}

export interface Scenario {
  name: string
  steps: Record<string, any>[]
}

/** The scenarios of the demo (../../scenarios). */
export function scenarios(): Scenario[] {
  const dir = scenariosDir()
  return readdirSync(dir)
    .filter((file) => file.endsWith('.yaml'))
    .sort()
    .flatMap((file) => (parse(readFileSync(join(dir, file), 'utf8')) as { cases: Scenario[] }).cases)
}
