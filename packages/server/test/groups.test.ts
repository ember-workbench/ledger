// The positions of a consumer group: the parts that conformance/runtime/groups.yaml cannot check.
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { main } from '../src/cli.js'
import { ConfigurationError, Consumer, Host, MemoryStore, positionStream, type NewMessage, type Runtime } from '../src/index.js'
import { Tools } from '../src/tools.js'
import { accountRuntime } from './support/account.js'

const SHARED = 'account:command+position-host'

const consumer = (messageStore: MemoryStore, groupMember?: number, groupSize?: number) =>
  new Consumer({ messageStore, category: 'account:command', name: 'host', groupMember, groupSize })

const dataOf = async (store: MemoryStore, stream: string) => (await store.readStream(stream)).map((message) => message.data)

const write = (store: MemoryStore, position: number) => store.write([{ type: 'ledger.position', data: { position } }], SHARED)

describe('the positions of a consumer', () => {
  let store: MemoryStore
  let warnings: string[]

  beforeEach(() => {
    store = new MemoryStore()
    warnings = []
    vi.spyOn(console, 'warn').mockImplementation((line: string) => void warnings.push(line))
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('names the streams', () => {
    expect(positionStream('account', 'balances')).toBe('account:position-balances')
    expect(positionStream('account:command', 'host')).toBe(SHARED)
    expect(positionStream('account:command', 'host', { member: 1, size: 2 })).toBe(`${SHARED}+1of2`)
    expect(consumer(store).positionStream).toBe(SHARED)
    expect(consumer(store, 0, 1).positionStream).toBe(SHARED)
    expect(consumer(store, 1, 2).positionStream).toBe(`${SHARED}+1of2`)
  })

  it('writes the same position as Ledger 0.1 for a consumer with no group', async () => {
    await store.write([{ type: 'account.open' }], 'account:command-a1')
    expect(await consumer(store).position()).toBe(1)
    await consumer(store).runOnce(async () => 'handled')
    expect(await dataOf(store, SHARED)).toEqual([{ position: 1 }])
    expect(await consumer(store).position()).toBe(2)
    expect(warnings).toEqual([])
  })

  it('moves a consumer with no group, and each group, with one message', async () => {
    await consumer(store).seek(7)
    expect(await dataOf(store, SHARED)).toEqual([{ position: 7, groupSize: 1 }])
    expect(await consumer(store).position()).toBe(8)
    expect(await consumer(store, 1, 2).position()).toBe(8)
    expect(await dataOf(store, SHARED)).toEqual([
      { position: 7, groupSize: 1 },
      { position: 7, groupSize: 2 },
    ])
    expect(warnings).toEqual([`[ledger] the group of 2 starts after position 7 of ${SHARED}.`])
  })

  it('moves one member, also before its first read', async () => {
    await consumer(store, 1, 2).seek(7)
    expect(await dataOf(store, `${SHARED}+1of2`)).toEqual([
      { position: 0, groupStart: 0 },
      { position: 7, groupStart: 0 },
    ])
    expect(await consumer(store, 1, 2).position()).toBe(8)
    expect(await consumer(store, 0, 2).position()).toBe(1)
  })

  it('tells one time that a group goes on from a position with no group', async () => {
    await write(store, 200)
    await consumer(store, 0, 2).position()
    await consumer(store, 1, 2).position()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(`the group of 2 starts after position 200 of ${SHARED}`)
    expect(warnings[0]).toContain('docs/views-and-processes.md')
  })

  it('writes one line to the log for each start of a group', async () => {
    const start = (size: number, position: number) => `[ledger] the group of ${size} starts after position ${position} of ${SHARED}.`
    expect(await consumer(store, 0, 2).position()).toBe(1)
    await consumer(store, 1, 2).position()
    await consumer(store, 0, 2).position()
    expect(warnings).toEqual([start(2, 0)])
    // A host of the old size starts again during a deploy, so the group of 3 starts two times.
    for (const size of [3, 2, 3]) await consumer(store, 1, size).position()
    expect(warnings).toEqual([start(2, 0), start(3, 0), start(2, 0), start(3, 0)])
  })

  it('refuses a member that the group does not have', () => {
    const refused: [unknown, unknown, string][] = [
      [2, 2, 'A group of 2 has no member 2: the members are from 0 to 1'],
      [-1, 2, 'A group of 2 has no member -1: the members are from 0 to 1'],
      [0.5, 2, 'A group of 2 has no member 0.5: the members are from 0 to 1'],
      [Number.NaN, 2, 'A group of 2 has no member NaN: the members are from 0 to 1'],
      ['1', 2, 'A group of 2 has no member 1: the members are from 0 to 1'],
      [undefined, 2, 'Give the member and the size of the group together'],
      [1, undefined, 'Give the member and the size of the group together'],
      [1, 1, 'A group of 1 has no member 1: the members are from 0 to 0'],
      [0, 0, 'The size of a group is a whole number of 1 or more, not 0'],
      [0, 1.5, 'The size of a group is a whole number of 1 or more, not 1.5'],
      [0, '2', 'The size of a group is a whole number of 1 or more, not 2'],
    ]
    for (const [member, size, message] of refused) {
      const make = () => consumer(store, member as number | undefined, size as number | undefined)
      expect(make, String([member, size])).toThrow(new ConfigurationError(message))
    }
    expect(consumer(store, 0).positionStream).toBe(SHARED)
    expect(consumer(store, undefined, 1).positionStream).toBe(SHARED)
    expect(consumer(store, 2, 3).positionStream).toBe(`${SHARED}+2of3`)
  })

  it('uses the start of the member that wrote it first', async () => {
    const other = consumer(store, 1, 2)
    const racing = new (class extends MemoryStore {
      override async write(messages: NewMessage[], stream: string, options: { expectedVersion?: number | null } = {}) {
        if (stream === SHARED && (await store.streamVersion(SHARED)) === 0) await other.position()
        return store.write(messages, stream, options)
      }
      override lastMessage = (stream: string) => store.lastMessage(stream)
    })()
    await write(store, 5)
    expect(await consumer(racing, 0, 2).position()).toBe(6)
    expect(await dataOf(store, SHARED)).toEqual([{ position: 5 }, { position: 5, groupSize: 2 }])
    expect(await dataOf(store, `${SHARED}+0of2`)).toEqual([{ position: 5, groupStart: 1 }])
  })

  it('does not hide an error of the message store', async () => {
    const failing = new (class extends MemoryStore {
      override async write(): Promise<number> {
        throw new Error('no connection')
      }
    })()
    await expect(consumer(failing, 0, 2).position()).rejects.toThrow('no connection')
  })

  it('starts again on an empty message store', async () => {
    await write(store, 200)
    const member = consumer(store, 0, 2)
    expect(await member.position()).toBe(201)
    await store.clear()
    expect(await member.position()).toBe(1)
  })
})

describe('the tools for a group', () => {
  let runtime: Runtime
  let lines: string[]
  let tools: Tools

  beforeEach(async () => {
    runtime = accountRuntime(new MemoryStore())
    lines = []
    tools = new Tools(runtime, (line) => lines.push(line))
    await runtime.sendCommand('account.open', { id: 'c1', data: { accountId: 'g1', customerId: 'x' } })
    await runtime.sendCommand('account.open', { id: 'c2', data: { accountId: 'g2', customerId: 'x' } })
  })

  const member = (groupMember: number) => new Host(runtime, { groupMember, groupSize: 2 })

  it('rewinds each member, or one member', async () => {
    for (const each of [0, 1]) expect((await member(each).consume())['skipped']).toBe(1)
    await tools.rewind('host')
    for (const each of [0, 1]) expect((await member(each).consume())['skipped']).toBe(1)
    await tools.rewind('host', member(1))
    expect((await member(0).consume())['skipped']).toBeUndefined()
    expect((await member(1).consume())['skipped']).toBe(1)
    expect(lines).toEqual([
      'ledger: the consumers named host start again from the first message',
      'ledger: the consumers named host start again from the first message (only member 1 of 2)',
    ])
  })

  it('lists the position of each member', async () => {
    for (const each of [0, 1]) await member(each).consume()
    await tools.streams('account:command+position')
    expect(lines.slice(1).map((line) => line.split(' ')[0])).toEqual([SHARED, `${SHARED}+0of2`, `${SHARED}+1of2`])
  })
})

describe('ledger-ts host and rewind', () => {
  const module = join(import.meta.dirname, 'support', 'cli-runtime.ts')

  it('runs a member, and refuses one of the two options alone', async () => {
    const lines: string[] = []
    const host = (...options: string[]) => main(['host', module, '--once', ...options], (line) => lines.push(line))
    expect(await host('--group-member', '1', '--group-size', '2')).toBe(0)
    expect(lines).toEqual([expect.stringContaining('skipped: 2')])
    await expect(host('--group-member', '1')).rejects.toThrow('Give --group-member and --group-size together')
    await expect(host('--group-size', '2')).rejects.toThrow('Give --group-member and --group-size together')
    await expect(host('--group-member', '2', '--group-size', '2')).rejects.toThrow('A group of 2 has no member 2')
  })

  it('takes a member and the size of its group', async () => {
    const lines: string[] = []
    const rewind = (...options: string[]) => main(['rewind', module, 'host', ...options], (line) => lines.push(line))
    expect(await rewind('--group-member', '1', '--group-size', '2')).toBe(0)
    expect(lines).toEqual(['ledger: the consumers named host start again from the first message (only member 1 of 2)'])
    await expect(rewind('--group-member', '1')).rejects.toThrow('Give --group-member and --group-size together')
    await expect(rewind('--group-size', '2')).rejects.toThrow('Give --group-member and --group-size together')
  })
})
