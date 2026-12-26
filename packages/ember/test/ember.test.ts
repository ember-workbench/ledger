// The Ember layer, on the modules of ember-source: tracking, destroyables, owners and test waiters.
import { destroy } from '@ember/destroyable'
import { setOwner } from '@ember/owner'
import { trackedObject } from '@ember/reactive/collections'
import { createCache, getValue } from '@glimmer/tracking/primitives/cache'
import { hasPendingWaiters } from '@ember/test-waiters'
import { describe, expect, it } from 'vitest'
import { entity, LedgerService, presenterRef } from '../src/index.js'
import { commandRef, entityTopic } from '../src/client/index.js'
import { FakeLedger } from '../src/test-support/index.js'

const Account = presenterRef<{ balance: number }>('points_account', 'points')
const Debit = commandRef<{ debitId: string; points: number }, { points_account: string }>('points.debit')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function serviceOn(ledger: FakeLedger) {
  const service = LedgerService.create()
  service.configure(ledger.clientOptions({ waitMs: 2_000 }))
  return service
}

describe('LedgerService', () => {
  it('needs a configuration', () => {
    const service = LedgerService.create()
    expect(service.isConfigured).toBe(false)
    expect(() => service.client).toThrow('configure()')
  })

  it('runs a command as a test waiter, until the topic gives the result', async () => {
    const ledger = new FakeLedger().command('points.debit', { status: 'pending' })
    const service = serviceOn(ledger)
    const running = service.run(Debit, { debitId: 'd1', points: 3 }, { points_account: 'a1' })
    await flush()
    expect(hasPendingWaiters()).toBe(true)
    ledger.finish(ledger.runs[0]!.clientId, { status: 'accepted' })
    expect((await running).status).toBe('accepted')
    await flush()
    expect(hasPendingWaiters()).toBe(false)
  })

  it('sends the headers of the host with the commands and with the Ledger requests', async () => {
    const ledger = new FakeLedger().command('points.debit', { status: 'accepted' }).presenter(Account, 'a1', { balance: 1 })
    const seen: Array<string | null> = []
    const service = LedgerService.create()
    service.configure({
      scribeUrl: '/scribe',
      baseUrl: '/ledger',
      fetch: (request) => {
        seen.push(`${request.method} ${request.headers.get('authorization')}`)
        return ledger.fetch(request)
      },
      headers: () => ({ authorization: 'Bearer t1' }),
    })
    await service.run(Debit, { debitId: 'd1', points: 3 }, { points_account: 'a1' })
    await service.present(Account, 'a1')
    expect(seen).toEqual(['POST Bearer t1', 'GET Bearer t1'])
  })
})

describe('entity()', () => {
  it('gives tracked values that change with the entity', async () => {
    const ledger = new FakeLedger().presenter(Account, 'a1', { balance: 10 })
    const service = serviceOn(ledger)
    const parent = {}
    setOwner(parent, { lookup: (name: string) => (name === 'service:ledger' ? service : undefined) } as never)
    const wallet = entity(parent, Account, () => 'a1')

    let renders = 0
    const render = createCache(() => {
      renders += 1
      return wallet.isLoading ? 'loading' : `${wallet.value?.balance} points at version ${wallet.version}`
    })
    expect(getValue(render)).toBe('loading')
    expect(hasPendingWaiters()).toBe(true)
    await flush()
    expect(hasPendingWaiters()).toBe(false)
    expect(getValue(render)).toBe('10 points at version 0')

    const before = renders
    expect(getValue(render)).toBe('10 points at version 0')
    expect(renders).toBe(before)

    ledger.presenter(Account, 'a1', { balance: 4 })
    await flush()
    expect(getValue(render)).toBe('4 points at version 1')

    destroy(parent)
    await flush()
    expect(ledger.topics.subscribers(entityTopic('points-a1'))).toBe(0)
  })

  it('starts a new watch when the ID changes, and stops the old one', async () => {
    const ledger = new FakeLedger().presenter(Account, 'a1', { balance: 1 }).presenter(Account, 'a2', { balance: 2 })
    const service = serviceOn(ledger)
    const args = trackedObject<{ accountId: string | null }>({ accountId: 'a1' })
    const parent = {}
    const wallet = entity(parent, Account, () => args.accountId, { ledger: service })
    const render = createCache(() => wallet.value?.balance ?? null)

    expect(getValue(render)).toBeNull()
    await flush()
    expect(getValue(render)).toBe(1)

    args.accountId = 'a2'
    expect(getValue(render)).toBeNull()
    expect(ledger.topics.subscribers(entityTopic('points-a1'))).toBe(0)
    await flush()
    expect(getValue(render)).toBe(2)

    args.accountId = null
    expect(getValue(render)).toBeNull()
    expect(ledger.topics.subscribers(entityTopic('points-a2'))).toBe(0)
    destroy(parent)
  })

  it('gives the error of a failed read', async () => {
    const service = serviceOn(new FakeLedger())
    const parent = {}
    const wallet = entity(parent, Account, () => 'missing', { ledger: service })
    const render = createCache(() => [wallet.isLoading, (wallet.error as { status?: number } | null)?.status ?? null])
    expect(getValue(render)).toEqual([true, null])
    await flush()
    expect(getValue(render)).toEqual([false, 404])
    destroy(parent)
  })

  it('starts no watch after its parent is destroyed', async () => {
    const ledger = new FakeLedger().presenter(Account, 'a1', { balance: 10 })
    const parent = {}
    const wallet = entity(parent, Account, () => 'a1', { ledger: serviceOn(ledger) })
    expect(wallet.value).toBeNull()
    await flush()
    destroy(parent)
    await flush()
    expect(wallet.value).toBeNull()
    expect(wallet.isLoading).toBe(false)
    await wallet.refresh()
    expect(ledger.topics.subscribers(entityTopic('points-a1'))).toBe(0)
  })

  it('needs the ledger service', () => {
    const wallet = entity({}, Account, () => 'a1')
    expect(() => wallet.value).toThrow('ledger service')
  })
})
