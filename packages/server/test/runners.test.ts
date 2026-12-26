// The runners of the conformance suites: matching, and the failures that a suite does not have.
import { describe, expect, it } from 'vitest'
import { check, mismatch, RuntimeRunner, StoreRunner } from '../src/conformance/index.js'
import { MemoryStore } from '../src/index.js'
import { FixedClock } from '../src/testing.js'
import { accountProjection, accountRuntime, readView } from './support/account.js'

const message = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no failure',
    (error: Error) => `${error.name}: ${error.message}`,
  )

describe('mismatch', () => {
  it.each<[unknown, unknown, string | null]>([
    [{ a: 1 }, { a: 1, b: 2 }, null],
    [{ a: { b: 1 } }, { a: { b: 2 } }, 'value.a.b: expected 1, got 2'],
    [{ a: 1, b: 1 }, { a: 2, b: 2 }, 'value.a: expected 1, got 2'],
    [{ a: null }, {}, 'value.a: expected null, got undefined'],
    [{ a: 1 }, [1], 'value: expected an object, got [1]'],
    [{}, null, 'value: expected an object, got null'],
    [{}, 'a', 'value: expected an object, got "a"'],
    [[1, { a: 2 }], [1, { a: 2, b: 3 }], null],
    [[1, 2], [1, 3], 'value[1]: expected 2, got 3'],
    [[1], [1, 2], 'value: expected 1 items, got 2: [1,2]'],
    [[1], { 0: 1 }, 'value: expected a list, got {"0":1}'],
    [[], null, 'value: expected a list, got null'],
    [true, 1, 'value: expected true, got 1'],
    [1n, 2n, 'value: expected "1n", got "2n"'],
    [null, null, null],
    [null, 0, 'value: expected null, got 0'],
    ['', 'b', 'value: expected "", got "b"'],
  ])('case %#', (expected, actual, problem) => {
    expect(mismatch(expected, actual)).toBe(problem)
  })

  it('names the step', () => {
    check([1], [1], 'step 1')
    expect(() => check([1], [2], 'step 1')).toThrow('step 1[0]: expected 1, got 2')
  })
})

describe('StoreRunner', () => {
  const store = new MemoryStore()
  const run = (...steps: Record<string, any>[]) => message(new StoreRunner(store).run({ name: 'x', steps }))
  const write = { write: { stream: '$cat.a-1', messages: [{ type: 'A' }] } }

  it('gives a failure', async () => {
    expect(await run({ ...write, raises: 'expected_version' })).toBe(
      'ConformanceFailure: step 1 (write): expected the error expected_version',
    )
    expect(await run(write, { ...write, returns: 0 })).toBe('ConformanceFailure: step 2 (write): expected 0, got 1')
    expect(await run({ nothing: {} })).toBe('ConformanceFailure: The store suite has no operation nothing')
    for (const name of ['constructor', '__proto__', 'toString', 'run', 'perform', 'cases']) {
      expect(await message(new StoreRunner(store).perform(name, {}))).toBe(`ConformanceFailure: The store suite has no operation ${name}`)
    }
    expect(await run({ read_category: { category: 'a', position: { after: 'x' } } })).toBe('ConformanceFailure: No message has the ID x')
  })

  it('does not catch another error', async () => {
    class Broken extends MemoryStore {
      override async streamVersion(): Promise<number | null> {
        throw new TypeError('broken')
      }
    }
    const steps = [{ stream_version: { stream: 'a-1' }, raises: 'expected_version' }]
    expect(await message(new StoreRunner(new Broken()).run({ name: 'x', steps }))).toBe('TypeError: broken')
  })

  it('gives the options of a step to the store', async () => {
    const metadata = (index: number) => ({ correlationStreamName: `c${index % 2}-1` })
    await store.write(
      [0, 1, 2, 3].map((index) => ({ id: `m${index}`, type: 'A', metadata: metadata(index) })),
      'opt-1',
    )
    const runner = new StoreRunner(store)
    const read = { category: 'opt', position: { after: 'm0' }, correlation: 'c1', batch_size: 1 }
    const ids = async (name: string, args: object) => ((await runner.perform(name, args)) as { id: string }[]).map((item) => item.id)
    expect(await ids('read_category', read)).toEqual(['m1'])
    const last = (await store.messageById('m3'))!.globalPosition
    expect(await ids('read_category', { ...read, position: last })).toEqual(['m3'])
    expect(await ids('read_category', { category: 'opt' })).toEqual(['m0', 'm1', 'm2', 'm3'])
    expect(await ids('read_stream', { stream: 'opt-1', position: 2, batch_size: 1 })).toEqual(['m2'])
    expect(await runner.perform('message_by_id', { id: 'none' })).toBeNull()
    expect(await runner.perform('last_message', { stream: 'none-1' })).toBeNull()
    expect(await runner.perform('time_of', { id: 'none' })).toEqual({ utc: false, within_seconds_of_now: null })
    expect(await runner.perform('time_of', { id: 'm0' })).toEqual({ utc: true, within_seconds_of_now: 60 })
  })
})

describe('RuntimeRunner', () => {
  const run = (options: ConstructorParameters<typeof RuntimeRunner>[3], ...steps: Record<string, any>[]) =>
    message(new RuntimeRunner(new MemoryStore(), accountRuntime, accountProjection, options).run({ name: 'x', steps }))
  const raw = { write_raw: { stream: '$cat.a-1', type: 'Raw' } }

  it('gives a failure', async () => {
    expect(await run({}, { nothing: null })).toBe('ConformanceFailure: The runtime suite has no operation nothing')
    expect(await run({}, { constructor: null })).toBe('ConformanceFailure: The runtime suite has no operation constructor')
    expect(await run({}, { time: '2026-01-01T00:00:00Z' })).toBe(
      'ConformanceFailure: The runner has no clock: give the clock option to the runner',
    )
    expect(await run({}, { view: { name: 'account_balances', id: 'a1' } })).toBe(
      'ConformanceFailure: The runner needs readView for the view operation',
    )
    expect(await run({ readView }, { view: { name: 'nothing', id: 'a1' } })).toBe('ConfigurationError: No view is named nothing')
    expect(await run({}, raw, { stream: { name: '$cat.a-1' }, expect: { count_at_least: 2 } })).toBe(
      'ConformanceFailure: step 2 (stream): expected at least 2, got 1',
    )
    expect(await run({}, { streams: { category: 'account' }, expect: [{}] })).toBe(
      'ConformanceFailure: step 1 (streams): expected 1 items, got 0: []',
    )
    expect(await run({}, { repeat: { times: 3, step: { ...raw, expect: { n: 1 } } } })).toBe(
      'ConformanceFailure: step 1 (repeat 0) (write_raw): expected an object, got null',
    )
    const store = Object.assign(new MemoryStore(), { clear: undefined }) as never
    expect(await message(new RuntimeRunner(store, accountRuntime, accountProjection).run({ name: 'x', steps: [] }))).toBe(
      'ConformanceFailure: The store needs clear() for the runtime suite',
    )
  })

  it('matches what a step expects', async () => {
    const clock = new FixedClock()
    const result = await run(
      { clock },
      { repeat: { times: 501, step: { write_raw: { stream: '$cat.a-1', type: 'Raw$n', data: { n: 1 } } } } },
      { stream: { name: '$cat.a-1' }, expect: { count: 501, count_at_least: 501 } },
      { causation: { stream: '$cat.a-1', position: 900 }, expect: {} },
      { cloud_event: { stream: '$cat.a-1', position: 900, source: 'x' }, expect: null },
      { contract: null, expect: { presenters: ['account'], commands: ['transfer.start'].concat(COMMANDS).reverse() } },
      { send: { type: 'no.such.command' }, expect: { status: 'error', error: 'No handler handles the command no.such.command' } },
      { time: '2026-05-01T00:00:00Z' },
      {
        send: { type: 'account.open', data: { accountId: 'a1', customerId: 'c1' }, interfere: 1 },
        expect: { status: 'accepted', attempts: 2 },
      },
      { present: { name: 'account', id: 'a1' }, expect: { balance: 0 } },
    )
    expect(result).toBe('no failure')
    expect(clock.now().toISOString()).toBe('2026-05-01T00:00:00.000Z')
  })
})

const COMMANDS = accountRuntime(new MemoryStore())
  .commandTypes.map((item) => item.type)
  .filter((type) => type !== 'transfer.start')
