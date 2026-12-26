// The consumer, the runtime and the entity store: the branches that the suites do not reach.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  command,
  ConfigurationError,
  Consumer,
  contract,
  defineProcess,
  EntityStore,
  event,
  ExpectedVersionError,
  field,
  Host,
  MemoryStore,
  type MessageStore,
  Runtime,
  toCloudEvent,
  toNewMessage,
  view,
} from '../src/index.js'
import { accountHandler, accountProjection, accountRuntime, Deposited, Open as OpenAccount } from './support/account.js'
import { CreditRejected, pointsHandler, pointsPresenter } from './support/points.js'

const numbered = (count: number) => Array.from({ length: count }, (_, index) => ({ type: String(index) }))

describe('Consumer', () => {
  const positions = async (store: MemoryStore, consumer: Consumer) =>
    (await store.readStream(consumer.positionStream)).map((message) => message.data['position'])

  it('reads in batches and writes its position at each interval', async () => {
    const store = new MemoryStore()
    await store.write(numbered(7), 'a-1')
    const consumer = new Consumer({ messageStore: store, category: 'a', batchSize: 2, positionInterval: 3 })
    const seen: string[] = []
    const read = async (message: { type: string }) => {
      seen.push(message.type)
      return Number(message.type) % 2 === 0 ? 'even' : 'odd'
    }
    expect(await consumer.runOnce(read)).toEqual({ even: 4, odd: 3 })
    expect(seen).toEqual(['0', '1', '2', '3', '4', '5', '6'])
    expect(await positions(store, consumer)).toEqual([3, 6, 7])
    expect(await consumer.runOnce(read)).toEqual({})
    expect(await positions(store, consumer)).toEqual([3, 6, 7])
  })

  it.each([
    [0, []],
    [1, [1]],
    [3, [3]],
    [4, [3, 4]],
  ])('stops before the unfinished message %i', async (stop, written) => {
    const store = new MemoryStore()
    await store.write(numbered(6), 'a-1')
    const consumer = new Consumer({ messageStore: store, category: 'a', batchSize: 2, positionInterval: 3 })
    const counts = await consumer.runOnce(async (message) => (message.type === String(stop) ? 'unfinished' : 'handled'))
    expect(counts).toEqual(stop ? { handled: stop, unfinished: 1 } : { unfinished: 1 })
    expect(await positions(store, consumer)).toEqual(written)
    const seen: string[] = []
    await consumer.runOnce(async (message) => (seen.push(message.type), 'handled'))
    expect(seen).toEqual(
      numbered(6)
        .map((message) => message.type)
        .slice(stop),
    )
  })
})

describe('Runtime', () => {
  const open = (accountId: string, id?: string) => ({ id, data: { accountId, customerId: 'c' } })

  it('needs a store with transactions for an inline view', async () => {
    const plain = Object.assign(new MemoryStore(), { transaction: undefined }) as unknown as MessageStore
    expect(() => accountRuntime(plain)).toThrow(ConfigurationError)
    let cleared: unknown
    const names = view({ name: 'names', reads: ['account'], clear: (context) => void (cleared = context.transaction) })
    expect(await new Runtime({ messageStore: plain, handlers: [accountHandler], views: [names] }).rebuildView('names')).toBe(0)
    expect(cleared).toBeNull()
  })

  it('has defaults for its options', () => {
    const messageStore = new MemoryStore()
    const runtime = new Runtime({ messageStore, handlers: [] })
    expect(runtime).toMatchObject({ handlers: [], views: [], processes: [], clocks: [], maxAttempts: 3, snapshots: true })
    expect(runtime.presenters.size).toBe(0)
    expect(Math.abs(runtime.clock().getTime() - Date.now())).toBeLessThan(1_000)
    expect(new Runtime({ messageStore, handlers: [], snapshots: false, maxAttempts: 1 })).toMatchObject({
      snapshots: false,
      maxAttempts: 1,
    })
  })

  it('names what it does not have', async () => {
    const runtime = accountRuntime(new MemoryStore())
    expect((await runtime.result('none')).status).toBe('not_found')
    const other = {
      id: '1',
      type: 'other',
      streamName: 'account:command-1',
      position: 0,
      globalPosition: 1,
      data: {},
      metadata: {},
      time: new Date(),
    }
    expect(await runtime.consumeCommand(other)).toBe('ignored')
    expect(() => runtime.viewNamed('nothing')).toThrow('No view is named nothing')
    expect(() => runtime.processNamed('nothing')).toThrow('No process is named nothing')
    expect(() => runtime.clockNamed('nothing')).toThrow('No clock is named nothing')
    expect(() => runtime.storeFor('nothing')).toThrow('No handler has the category nothing')
    await expect(runtime.present('nothing', '1')).rejects.toThrow('No presenter is named nothing')
  })

  it('leaves a command unfinished after a conflict in each attempt', async () => {
    const store = new MemoryStore()
    const runtime = accountRuntime(store, { maxAttempts: 2 })
    runtime.beforeEntityWrite = async (stream) => void (await store.write([{ type: 'Other' }], stream))
    expect(await runtime.sendCommand('account.open', open('a1', 'c1'))).toMatchObject({ status: 'unfinished', attempts: 2, events: [] })
    const [first] = await store.readStream('account:command-a1')
    expect(await runtime.consumeCommand(first!)).toBe('unfinished')
    runtime.beforeEntityWrite = null
    // The next command first handles the earlier command of its entity.
    const next = await runtime.sendCommand('account.deposit', { data: { accountId: 'a1', depositId: 'd', amount: 5 } })
    expect(next).toMatchObject({ status: 'accepted', attempts: 2 })
    expect((await runtime.result('c1')).status).toBe('accepted')
    expect(await runtime.consumeCommand(first!)).toBe('skipped')
  })

  it('does not handle the next command of the entity when it consumes one', async () => {
    const runtime = accountRuntime(new MemoryStore())
    await runtime.sendCommand('account.open', { ...open('a1', 'c1'), mode: 'async' })
    await runtime.sendCommand('account.open', { ...open('a1', 'c2'), mode: 'async' })
    const [first] = await runtime.messageStore.readStream('account:command-a1')
    expect(await runtime.consumeCommand(first!)).toBe('handled')
    expect([(await runtime.result('c1')).status, (await runtime.result('c2')).status]).toEqual(['accepted', 'pending'])
  })

  it('throws an error of a handler or of a store, with no other attempt', async () => {
    const store = new MemoryStore()
    const runtime = accountRuntime(store)
    let attempts = 0
    runtime.beforeEntityWrite = () => {
      attempts += 1
      throw new TypeError('broken')
    }
    await expect(runtime.sendCommand('account.open', open('a1'))).rejects.toThrow('broken')
    expect(attempts).toBe(1)
    store.write = async () => {
      throw new TypeError('no connection')
    }
    await expect(runtime.sendCommand('account.open', open('a1'))).rejects.toThrow('no connection')
    await expect(runtime.sendCommand('account.open', { data: {} })).rejects.toThrow('account.open has no accountId')
  })

  it('takes the ID, the mode and the metadata of a command', async () => {
    const runtime = accountRuntime(new MemoryStore())
    const message = OpenAccount.create({ accountId: 'a1', customerId: 'c' }, { userId: 'u0', replyStreamName: 'r-1' })
    const metadata = { userId: 'u1', commandTime: '2026-01-01T01:00:00+01:00' }
    expect((await runtime.sendCommand(message, { id: 'c1', mode: 'async', metadata })).status).toBe('pending')
    expect((await runtime.messageStore.messageById('c1'))?.metadata).toEqual({
      userId: 'u1',
      replyStreamName: 'r-1',
      commandTime: '2026-01-01T00:00:00.000Z',
    })
    expect(await runtime.sendCommand(message, { id: 'c1' })).toMatchObject({ status: 'pending', replayed: true })
    expect((await new Host(runtime).consume())['handled']).toBe(1)
    expect((await runtime.result('c1')).status).toBe('accepted')
  })

  it('gives only the events of the entity in a result', async () => {
    const store = new MemoryStore()
    const runtime = accountRuntime(store)
    await runtime.sendCommand('account.open', open('a1', 'c1'))
    await store.write([{ type: 'Copy', metadata: { causationMessageId: 'c1' } }], 'copies-1')
    expect((await runtime.result('c1')).events.map((item) => item.type)).toEqual(['AccountOpened'])
  })

  it('reads each batch of a rebuild, and moves the consumer of an async view', async () => {
    const store = new MemoryStore()
    const runtime = accountRuntime(store)
    const deposits = Array.from({ length: 1500 }, () => toNewMessage(Deposited.create({ accountId: 'a1', depositId: 'd', amount: 1 })))
    await store.write(deposits, 'account-a1')
    await store.write([{ type: 'Other' }], 'other-1')
    expect(await runtime.rebuildView('account_activity')).toBe(1500)
    expect(await new Consumer({ messageStore: store, category: 'account', name: 'account_activity' }).position()).toBe(1501)
    expect(await runtime.rebuildView('account_balances')).toBe(1500)
    expect(await store.lastMessage('account:position-account_balances')).toBeNull()
  })
})

describe('Host', () => {
  it('has a consumer for each command stream, async view and process', () => {
    const consumers = new Host(accountRuntime(new MemoryStore()), { name: 'n', groupMember: 1, groupSize: 2 }).consumers
    expect(consumers.map(([consumer]) => [consumer.category, consumer.name, consumer.correlation])).toEqual([
      ['account:command', 'n', null],
      ['transfer:command', 'n', null],
      ['account', 'account_activity', null],
      ['transfer', 'transfer', null],
      ['account', 'transfer', 'transfer'],
    ])
    expect(consumers.every(([consumer]) => consumer.groupMember === 1 && consumer.groupSize === 2)).toBe(true)
    const source = defineProcess({ name: 'p', reads: [{ category: 'x' }] })
    const consumer = new Host(new Runtime({ messageStore: new MemoryStore(), handlers: [], processes: [source] })).consumers[0]?.[0]
    expect(consumer).toMatchObject({ name: 'p', correlation: null, groupMember: null, groupSize: null })
  })
})

/** Keeps the reads of streams, and can refuse the snapshots. */
class CountingStore extends MemoryStore {
  reads: [string, number][] = []
  refuse = false

  override async readStream(streamName: string, options: { position?: number; batchSize?: number } = {}) {
    this.reads.push([streamName, options.position ?? 0])
    return super.readStream(streamName, options)
  }

  override async write(...args: Parameters<MemoryStore['write']>) {
    if (this.refuse && args[1].includes(':snapshot-')) throw new ExpectedVersionError('refused')
    return super.write(...args)
  }
}

describe('EntityStore', () => {
  const deposits = (count: number, amount = 1) =>
    Array.from({ length: count }, () => toNewMessage(Deposited.create({ accountId: 'a1', depositId: 'd', amount })))
  const entities = (store: MemoryStore, snapshots = true) => new EntityStore(store, accountProjection, 'account', undefined, snapshots, 4)
  const short = ({ entity, version, snapshotUsed, snapshotVersion }: Awaited<ReturnType<EntityStore<any>['fetch']>>) => [
    entity.balance,
    version,
    snapshotUsed,
    snapshotVersion,
  ]
  afterEach(() => vi.restoreAllMocks())

  it('reads from its cache, then from a snapshot', async () => {
    const store = new CountingStore()
    const accounts = entities(store)
    expect(short(await accounts.fetch('a1'))).toEqual([0, null, false, null])
    await store.write(deposits(12), 'account-a1')
    expect(short(await accounts.fetch('a1'))).toEqual([12, 11, false, 11])
    expect(await store.readStream('account:snapshot-a1')).toHaveLength(1)

    store.reads = []
    await store.write(deposits(5), 'account-a1')
    expect(short(await accounts.fetch('a1'))).toEqual([17, 16, false, 11])
    expect(store.reads).toEqual([
      ['account-a1', 11],
      ['account-a1', 15],
    ])
    expect(short(await accounts.fetch('a1', { useCache: false }))).toEqual([17, 16, true, 11])
    accounts.cache.clear()
    expect((await accounts.fetch('a1', { useCache: false, snapshots: false })).snapshotUsed).toBe(false)
    expect(accounts.cache.get('account-a1')).toBeNull()
    expect((await accounts.fetch('a1', { useCache: false, schemaVersion: 2 })).snapshotUsed).toBe(false)
    expect(await store.readStream('account:snapshot-a1')).toHaveLength(1)
  })

  it('puts a snapshot with no newer event into the cache', async () => {
    const store = new CountingStore()
    await store.write(deposits(10), 'account-a1')
    await entities(store).fetch('a1')
    const accounts = entities(store)
    expect((await accounts.fetch('a1')).snapshotUsed).toBe(true)
    store.reads = []
    expect(short(await accounts.fetch('a1'))).toEqual([10, 9, false, 9])
    expect(store.reads).toEqual([['account-a1', 9]])
  })

  it('reads a stale entry of the cache again', async () => {
    const store = new CountingStore()
    const accounts = entities(store, false)
    await store.write(deposits(3), 'account-a1')
    await accounts.fetch('a1')
    await store.clear()
    expect((await accounts.fetch('a1')).version).toBeNull()
    expect(accounts.cache.get('account-a1')).toBeNull()
    await store.write(deposits(3, 2), 'account-a1')
    expect((await accounts.fetch('a1')).entity.balance).toBe(6)
    await store.clear()
    await store.write(deposits(3, 5), 'account-a1')
    expect((await accounts.fetch('a1')).entity.balance).toBe(15)
  })

  it('does not fail a read when the snapshot is not written', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const store = new CountingStore()
    store.refuse = true
    await store.write(deposits(10), 'account-a1')
    expect((await entities(store).fetch('a1')).entity.balance).toBe(10)
    expect(warn).toHaveBeenCalledWith('[ledger] the snapshot of account-a1 was not written: refused')
  })

  it('reads each batch of a replay', async () => {
    const store = new MemoryStore()
    await store.write(deposits(9), 'account-a1')
    expect((await entities(store).replay('a1')).map(([, entity]) => entity['balance'])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })
})

describe('command()', () => {
  const fields = { boardId: field.string({ required: true }), reference: field.string() }
  const Refused = event('test.refused', { reason: field.string() })

  it('has defaults for its options', () => {
    const Plain = command('test.plain', fields, { idField: 'boardId' })
    expect(Plain).toMatchObject({
      kind: 'command',
      type: 'test.plain',
      idField: 'boardId',
      category: null,
      mode: 'direct',
      reservation: null,
      rejections: [],
      title: null,
      needs: [],
      entityFrom: null,
      allowed: null,
    })
    expect(Plain.argumentsSchema()).toEqual(Plain.jsonSchema())
    expect(() => command('test.bad', fields, { idField: 'other' as never })).toThrow('test.bad: the ID field other is not a field')
  })

  it('does not change the reasons that the app gives', () => {
    const rejects = [
      { event: Refused, reasons: ['a'] },
      { event: Refused, reasons: ['b'] },
    ]
    const Twice = command('test.twice', fields, { idField: 'boardId', rejects })
    Twice.rejections[0]!.reasons.push('c')
    expect(Twice.rejections).toEqual([{ event: Refused, reasons: ['a', 'b', 'c'] }])
    expect(rejects.map((item) => item.reasons)).toEqual([['a'], ['b']])
    const Once = command('test.once', fields, { idField: 'boardId', rejects: [rejects[0]!] })
    expect(Once.rejections[0]!.reasons).not.toBe(rejects[0]!.reasons)
  })

  it('merges the reasons of the reservation and of the rejections, and the needs', () => {
    const Full = command('test.full', fields, {
      idField: 'boardId',
      category: 'board',
      mode: 'async',
      title: 'Full',
      reserve: { category: 'boardReference', field: 'reference', rejection: Refused },
      rejects: [
        { event: Refused, reasons: ['closed', 'duplicate_reference'] },
        { event: CreditRejected, reasons: ['x'] },
      ],
      needs: ['user', 'board', 'user'],
      entityFrom: 'board',
    })
    expect(Full.reservation).toEqual({ category: 'boardReference', field: 'reference', rejection: Refused, reason: 'duplicate_reference' })
    expect(Full.rejections).toEqual([
      { event: Refused, reasons: ['duplicate_reference', 'closed'] },
      { event: CreditRejected, reasons: ['x'] },
    ])
    expect([Full.category, Full.mode, Full.title, Full.needs, Full.entityFrom]).toEqual([
      'board',
      'async',
      'Full',
      ['user', 'board'],
      'board',
    ])
    expect(Full.argumentsSchema()).toEqual({ type: 'object', properties: { reference: { type: 'string' } }, required: [] })
  })
})

describe('the exports', () => {
  it('writes the contract of the points domain', () => {
    const runtime = new Runtime({ messageStore: new MemoryStore(), handlers: [pointsHandler], presenters: [pointsPresenter] })
    const { commands } = contract(runtime) as { commands: object[] }
    expect(Object.keys(commands[1]!)).toEqual([
      'type',
      'title',
      'category',
      'idField',
      'mode',
      'entityFrom',
      'fields',
      'schema',
      'reservation',
      'rejections',
    ])
    expect(Object.keys(commands[0]!)).toEqual(['type', 'title', 'category', 'idField', 'mode', 'fields', 'schema', 'rejections'])
  })

  it('leaves the empty attributes out of a cloud event', () => {
    const message = { id: '1', type: 'A', data: {}, metadata: { schemaVersion: 2, correlationStreamName: 't-1' } }
    expect(toCloudEvent(message as never, { source: 's' })).toEqual({
      specversion: '1.0',
      id: '1',
      source: 's',
      type: 'A',
      datacontenttype: 'application/json',
      data: {},
      ledgercorrelation: 't-1',
      ledgerschemaversion: '2',
    })
    const full = { ...message, metadata: { causationMessageId: 'c' }, streamName: 'a-1', position: 0, globalPosition: 7, time: new Date(0) }
    expect(toCloudEvent(full, { source: 's' })).toMatchObject({
      subject: 'a-1',
      time: '1970-01-01T00:00:00.000Z',
      ledgerposition: '0',
      ledgerglobalposition: '7',
      ledgercausationid: 'c',
    })
  })
})
