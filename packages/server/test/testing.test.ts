import { describe, expect, it } from 'vitest'
import { HandlerContext } from '../src/handler.js'
import { FixedClock, Harness, controls, handle, project } from '../src/testing.js'
import {
  AccountOpened,
  Deposit,
  StartTransfer,
  Withdraw,
  accountActivity,
  accountHandler,
  accountProjection,
  activityRows,
  touchClock,
  transferHandler,
  transferProcess,
} from './support/account.js'

const opened = () => AccountOpened.create({ accountId: 'a1', customerId: 'c1' })

describe('the testing kit', () => {
  it('runs a handler on the given events', async () => {
    const result = await handle(accountHandler, Deposit.create({ accountId: 'a1', depositId: 'd1', amount: 5 }), { given: [opened()] })
    expect(result.status).toBe('accepted')
    expect(result.types).toEqual(['Deposited'])
    expect(result.entity.balance).toBe(5)
  })

  it('gives a rejection and its reason', async () => {
    const result = await handle(accountHandler, Withdraw.create({ accountId: 'a1', withdrawalId: 'w1', amount: 5 }), { given: [opened()] })
    expect([result.status, result.reason, result.types]).toEqual(['rejected', 'insufficient_funds', ['WithdrawalRejected']])
    expect(result.entity.balance).toBe(0)
  })

  it('gives the command a time, and the events have it', async () => {
    const command = Deposit.create({ accountId: 'a1', depositId: 'd1', amount: 5 })
    const result = await handle(accountHandler, command, { given: [opened()], time: '2026-03-01T10:00:00Z' })
    expect(result.events.map((event) => event.metadata['commandTime'])).toEqual(['2026-03-01T10:00:00.000Z'])
    expect(new HandlerContext(command).time).toEqual(new Date('2026-03-01T10:00:00Z'))
  })

  it('gives the stored time to a command without commandTime', () => {
    const command = Deposit.create({ accountId: 'a1', depositId: 'd1', amount: 5 })
    command.time = new Date('2026-04-01T12:00:00Z')
    expect(new HandlerContext(command).time).toEqual(new Date('2026-04-01T12:00:00Z'))
  })

  it('applies events and upcasts the stored form', () => {
    const old = controls.messageData({ type: 'Deposited', data: { accountId: 'a1', depositId: 'd', value: 7 }, metadata: { schemaVersion: 1 } })
    const entity = project(accountProjection, [opened(), old])
    expect([entity.balance, entity.status]).toEqual([7, 'open'])
  })

  it('has controls that are the same in each run', () => {
    expect(controls.id('x')).toBe(controls.id('x'))
    expect(controls.id('x')).not.toBe(controls.id('y'))
    expect(controls.time(60).toISOString()).toBe('2026-01-01T00:01:00.000Z')
  })

  it('runs given, when and then with a fixed clock', async () => {
    activityRows.clear()
    const harness = new Harness({
      handlers: [accountHandler, transferHandler],
      processes: [transferProcess],
      clocks: [touchClock],
      views: [accountActivity],
    })
    await harness.given('account-a1', opened())
    await harness.given('account-b1', AccountOpened.create({ accountId: 'b1', customerId: 'c2' }))
    expect((await harness.when(Deposit.create({ accountId: 'a1', depositId: 'd1', amount: 50 }))).status).toBe('accepted')

    await harness.when(StartTransfer.create({ transferId: 't1', sourceId: 'a1', targetId: 'b1', amount: 20 }))
    const counts = await harness.settle()
    expect(counts['processed']).toBe(3)
    expect([(await harness.entity('account', 'a1')).balance, (await harness.entity('account', 'b1')).balance]).toEqual([30, 20])
    expect(await harness.types('transfer-t1')).toEqual(['TransferStarted', 'ledger.handled', 'TransferCompleted', 'ledger.handled'])
    expect(activityRows.read('a1')).toEqual({ exists: true, deposits: 1, withdrawals: 1, version: 3 })

    expect(harness.clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z')
    harness.clock.advance(90)
    expect(harness.runtime.clock().toISOString()).toBe('2026-01-01T00:01:30.000Z')
    expect(harness.publisher.on('ledger.entity.account-a1').length).toBeGreaterThan(0)
  })

  it('has a fixed clock that reads a time string', () => {
    const clock = new FixedClock('2026-03-01T10:00:00Z')
    expect(clock.now().toISOString()).toBe('2026-03-01T10:00:00.000Z')
    clock.set('2026-03-02T00:00:00Z')
    expect(clock.now().getUTCDate()).toBe(2)
  })
})
