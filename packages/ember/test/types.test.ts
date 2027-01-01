// Checks of the generated types. tsc checks the @ts-expect-error lines; vitest runs the rest.
import { describe, expect, it } from 'vitest'
import { eventData, LedgerClient, type ReasonOf } from '../src/client/index.js'
import { FakeLedger } from '../src/test-support/index.js'
import { type LedgerEvents, PointsAccount, PointsCredit, type PointsOpen } from './generated/points.js'

describe('the generated refs', () => {
  it('type the arguments, the context, the reasons and the presenter data', async () => {
    const ledger = new FakeLedger()
      .command('points.credit', { status: 'accepted', events: [{ type: 'points.credited', data: { accountId: 'a1', creditId: 'c1', points: 3 } }] })
      .command('points.open', { status: 'rejected', reason: 'x' })
      .presenter(PointsAccount, 'a1', { balance: 3, status: 'open' })
    const client = new LedgerClient(ledger.clientOptions())

    const result = await client.run(PointsCredit, { creditId: 'c1', points: 3 }, { points_account: 'a1' })
    const reason: 'duplicate_reference' | 'not_open' | null = result.reason
    expect(reason).toBeNull()
    const credited = eventData<LedgerEvents, 'points.credited'>(result, 'points.credited')
    expect(credited?.points).toBe(3)

    const value = await client.present(PointsAccount, 'a1')
    const balance: number | undefined = value.data.balance
    expect(balance).toBe(3)

    // @ts-expect-error points is a required argument
    await client.run(PointsCredit, { creditId: 'c1' }, { points_account: 'a1' }).catch(() => undefined)
    // @ts-expect-error the context needs points_account
    await client.run(PointsCredit, { creditId: 'c1', points: 1 }, { account: 'a1' }).catch(() => undefined)
    // @ts-expect-error accountId comes from the context, not the arguments
    await client.run(PointsCredit, { creditId: 'c1', points: 1, accountId: 'a1' }, { points_account: 'a1' }).catch(() => undefined)
    // points.open has no rejection reasons, so its reason is always null.
    const noReasons: [ReasonOf<typeof PointsOpen>] extends [never] ? true : false = true
    expect(noReasons).toBe(true)
  })
})
