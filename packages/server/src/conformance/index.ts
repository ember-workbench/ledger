import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { toCloudEvent } from '../cloud-events.js'
import { contract } from '../contract.js'
import { Consumer } from '../consumer.js'
import { DuplicateMessageIdError, ExpectedVersionError } from '../errors.js'
import type { MessageData } from '../message-data.js'
import { formatTime } from '../message.js'
import type { MessageStore } from '../message-store.js'
import type { Projection } from '../projection.js'
import type { Result } from '../result.js'
import type { Runtime } from '../runtime.js'
import { Host } from '../host.js'
import { Inspector } from '../inspector.js'
import { EntityStore } from '../store.js'
import { groupHash } from '../stream-name.js'

/** A step did not give the expected value. */
export class ConformanceFailure extends Error {
  override name = 'ConformanceFailure'
}

export interface Case {
  name: string
  capabilities?: string[]
  steps: Record<string, any>[]
}

/** The folder of the YAML suites: LEDGER_CONFORMANCE, or a `conformance` folder above this file. */
export function conformanceRoot(): string {
  const fromEnv = process.env['LEDGER_CONFORMANCE']
  if (fromEnv && existsSync(join(fromEnv, 'store'))) return fromEnv
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 8; i += 1) {
    const candidate = join(dir, 'conformance')
    if (existsSync(join(candidate, 'store'))) return candidate
    dir = resolve(dir, '..')
  }
  throw new Error('The conformance suites were not found. Set LEDGER_CONFORMANCE.')
}

/** Integers outside the safe range stay BigInt, so the hash vectors keep their value. */
function numbers(value: unknown): unknown {
  if (typeof value === 'bigint') return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value
  if (Array.isArray(value)) return value.map(numbers)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, numbers(item)]))
  return value
}

export function loadCases(suite: 'store' | 'runtime'): Case[] {
  const dir = join(conformanceRoot(), suite)
  return readdirSync(dir)
    .filter((file) => file.endsWith('.yaml'))
    .sort()
    .flatMap((file) => (numbers(parse(readFileSync(join(dir, file), 'utf8'), { intAsBigInt: true })) as { cases: Case[] }).cases)
}

const TOKEN = /\$(cat|id)\.([a-z0-9_]+)/g

/** Replaces $cat.<name>, $id.<name> and $n in each string of a value. */
export function substitute(value: unknown, vars: Map<string, string>, index?: number): any {
  if (typeof value === 'string') {
    const text = index === undefined ? value : value.replace(/\$n(?![a-z])/g, String(index))
    return text.replace(TOKEN, (_match, kind: string, name: string) => {
      const key = `${kind}.${name}`
      if (!vars.has(key)) vars.set(key, kind === 'cat' ? `test${randomBytes(5).toString('hex')}` : randomUUID())
      return vars.get(key) as string
    })
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, vars, index))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, vars, index)]))
  }
  return value
}

/** Partial matching: each key of an expected object must match. Lists must have equal lengths. */
export function mismatch(expected: unknown, actual: unknown, path = 'value'): string | null {
  const here = mismatchHere(expected, actual, path)
  if (here) return here
  for (const [childPath, item, value] of children(expected, actual, path)) {
    const problem = mismatch(item, value, childPath)
    if (problem) return problem
  }
  return null
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** The mismatch of a value itself, not of the values in it. */
function mismatchHere(expected: unknown, actual: unknown, path: string): string | null {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path}: expected a list, got ${show(actual)}`
    if (expected.length === actual.length) return null
    return `${path}: expected ${expected.length} items, got ${actual.length}: ${show(actual)}`
  }
  if (isObject(expected)) return isObject(actual) ? null : `${path}: expected an object, got ${show(actual)}`
  return expected === actual ? null : `${path}: expected ${show(expected)}, got ${show(actual)}`
}

/** The path, the expected value and the actual value of each item of a list or an object. */
function* children(expected: unknown, actual: any, path: string): Generator<[string, unknown, unknown]> {
  if (Array.isArray(expected)) {
    for (const [index, item] of expected.entries()) yield [`${path}[${index}]`, item, actual[index]]
  } else if (isObject(expected)) {
    for (const [key, item] of Object.entries(expected)) yield [`${path}.${key}`, item, actual[key]]
  }
}

const show = (value: unknown) => JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item))

export function check(expected: unknown, actual: unknown, label: string): void {
  const problem = mismatch(expected, actual, label)
  if (problem) throw new ConformanceFailure(problem)
}

export const messageHash = (message: MessageData | null) =>
  message && {
    id: message.id,
    type: message.type,
    stream_name: message.streamName,
    position: message.position,
    global_position: message.globalPosition,
    data: message.data,
    metadata: message.metadata,
    time: message.time,
  }

const ERRORS = { expected_version: ExpectedVersionError, duplicate_message_id: DuplicateMessageIdError } as const

type Args = Record<string, any>
/** An operation of a suite. A Map has no inherited names, so an unknown operation is not found. */
type Operations<R> = ReadonlyMap<string, (runner: R, args: Args) => unknown>

/** Runs the store suite on a store adapter. */
export class StoreRunner {
  static readonly #operations: Operations<StoreRunner> = new Map<string, (runner: StoreRunner, args: Args) => unknown>([
    ['write', (runner, args) => runner.write(args)],
    ['read_stream', (runner, args) => runner.readStream(args)],
    ['read_category', (runner, args) => runner.readCategory(args)],
    ['last_message', async (runner, args) => messageHash(await runner.store.lastMessage(args['stream']))],
    ['stream_version', (runner, args) => runner.store.streamVersion(args['stream'])],
    ['message_by_id', async (runner, args) => messageHash(await runner.store.messageById(args['id']))],
    ['read_by_causation', async (runner, args) => (await runner.store.readByCausation(args['id'])).map(messageHash)],
    ['group_hash', (_runner, args) => groupHash(String(args['cardinal_id']))],
    ['time_of', (runner, args) => runner.timeOf(args['id'])],
    ['concurrent_write', (runner, args) => runner.concurrentWrite(args)],
    ['late_commit', (runner, args) => runner.lateCommit(args['category'])],
  ])

  constructor(readonly store: MessageStore) {}

  cases(): Case[] {
    return loadCases('store')
  }

  supported(kase: Case): boolean {
    return (kase.capabilities ?? []).every((capability) => (this.store.capabilities as readonly string[]).includes(capability))
  }

  async run(kase: Case): Promise<void> {
    const vars = new Map<string, string>()
    for (const [index, raw] of kase.steps.entries()) await this.runStep(substitute(raw, vars), index + 1)
  }

  private async runStep(step: Args, number: number): Promise<void> {
    const [operation, args] = Object.entries(step).find(([key]) => key !== 'returns' && key !== 'raises') ?? []
    const label = `step ${number} (${operation})`
    if ('raises' in step) {
      await this.expectError(step['raises'], label, () => this.perform(operation as string, args ?? {}))
      return
    }
    const actual = await this.perform(operation as string, args ?? {})
    if ('returns' in step) check(step['returns'], actual, label)
  }

  private async expectError(name: string, label: string, perform: () => Promise<unknown>): Promise<void> {
    const errorClass = ERRORS[name as keyof typeof ERRORS]
    try {
      await perform()
    } catch (error) {
      if (error instanceof errorClass) return
      throw error
    }
    throw new ConformanceFailure(`${label}: expected the error ${name}`)
  }

  async perform(operation: string, args: Record<string, any>): Promise<unknown> {
    const run = StoreRunner.#operations.get(operation)
    if (!run) throw new ConformanceFailure(`The store suite has no operation ${operation}`)
    return run(this, args)
  }

  private write(args: Args): Promise<number> {
    return this.store.write(
      args['messages'].map((message: any) => ({ id: message.id, type: message.type, data: message.data ?? {}, metadata: message.metadata ?? {} })),
      args['stream'],
      { expectedVersion: args['expected_version'] ?? null },
    )
  }

  private async readStream(args: Args) {
    return (await this.store.readStream(args['stream'], { position: args['position'], batchSize: args['batch_size'] })).map(messageHash)
  }

  private async readCategory(args: Args) {
    const messages = await this.store.readCategory(args['category'], {
      position: await this.position(args['position']),
      batchSize: args['batch_size'],
      correlation: args['correlation'],
      consumerGroupMember: args['consumer_group_member'],
      consumerGroupSize: args['consumer_group_size'],
    })
    return messages.map(messageHash)
  }

  private async timeOf(id: string) {
    const time = (await this.store.messageById(id))?.time
    const valid = time instanceof Date && !Number.isNaN(time.getTime())
    return { utc: valid, within_seconds_of_now: valid && Math.abs(Date.now() - time.getTime()) <= 60_000 ? 60 : null }
  }

  private async position(value: unknown): Promise<number | undefined> {
    if (value === undefined || value === null) return undefined
    if (typeof value === 'number') return value
    const after = (value as { after: string }).after
    const message = await this.store.messageById(after)
    if (!message) throw new ConformanceFailure(`No message has the ID ${after}`)
    return message.globalPosition + 1
  }

  private async concurrentWrite(args: Args) {
    const outcomes = await Promise.all(
      Array.from({ length: args['writers'] as number }, async () => {
        try {
          await this.store.write([{ type: 'Concurrent', data: {} }], args['stream'], { expectedVersion: args['expected_version'] ?? null })
          return 'ok'
        } catch (error) {
          if (error instanceof ExpectedVersionError) return 'conflict'
          throw error
        }
      }),
    )
    return {
      succeeded: outcomes.filter((outcome) => outcome === 'ok').length,
      expected_version_errors: outcomes.filter((outcome) => outcome === 'conflict').length,
    }
  }

  /**
   * Transaction A writes to stream 1 and stays open. Transaction B writes to stream 2 of the same
   * category. A reader reads the category and moves its position. Then A commits, and the reader
   * reads again. It must see both messages.
   */
  private async lateCommit(category: string) {
    const store = this.store
    if (!store.transaction) throw new ConformanceFailure('The store has no transaction')
    let written!: () => void
    const wroteA = new Promise<void>((resolve) => (written = resolve))
    let commit!: () => void
    const commitA = new Promise<void>((resolve) => (commit = resolve))
    const transactionA = store.transaction(async (writer) => {
      await writer.write([{ type: 'Late', data: {} }], `${category}-1`)
      written()
      await commitA
    })
    // A transaction that fails before its write gives its error here.
    await Promise.race([wroteA, transactionA])
    const transactionB = store.write([{ type: 'Early', data: {} }], `${category}-2`)
    await new Promise((resolve) => setTimeout(resolve, 300))

    const seen = new Set<string>()
    let next = 1
    const read = async () => {
      for (const message of await store.readCategory(category, { position: next })) {
        seen.add(message.id)
        next = message.globalPosition + 1
      }
    }
    await read()
    commit()
    await transactionA
    await transactionB
    await read()
    return { seen: seen.size }
  }
}

/** Runs the runtime suite on the account fixture. Each case starts with an empty store. */
export interface RuntimeRunnerOptions {
  /** Reads the row of an account in a view of the fixture: the row with `exists: true`, or `{ exists: false }`. */
  readView?: (name: string, id: string) => Record<string, unknown>
  /** The clock of the runtime, for the `time` step: a FixedClock that buildRuntime gives to the runtime. */
  clock?: { set(time: Date | string): Date }
}

export class RuntimeRunner {
  static readonly #operations: Operations<RuntimeRunner> = new Map<string, (runner: RuntimeRunner, args: Args) => unknown>([
    ['send', (runner, args) => runner.send(args)],
    ['time', (runner, args) => runner.setTime(args as unknown as string)],
    ['consume', (runner, args) => runner.consume(args['category'])],
    ['result', async (runner, args) => resultHash(await runner.#runtime.result(args['id']))],
    ['entity', (runner, args) => runner.entity(args)],
    ['present', (runner, args) => runner.#runtime.present(args['name'], args['id'])],
    ['stream', (runner, args) => runner.stream(args['name'])],
    ['write_raw', (runner, args) => runner.writeRaw(args)],
    ['compare_entity', (runner, args) => runner.compareEntity(args['id'])],
    ['causation', async (runner, args) => (await runner.messageAt(args))?.metadata ?? {}],
    ['contract', (runner) => runner.contract()],
    ['run_host', (runner) => runner.runHost()],
    ['rewind', (runner, args) => runner.#host.rewind(args['name']).then(() => null)],
    ['view', (runner, args) => runner.view(args['name'], args['id'])],
    ['rebuild_view', async (runner, args) => ({ applied: await runner.#runtime.rebuildView(args['name']) })],
    ['clock', (runner, args) => runner.#runtime.tick(args['name'], new Date(args['at']))],
    ['streams', (runner, args) => runner.inspector.streams(args['category'])],
    ['read', (runner, args) => runner.inspector.read(args['name'], { position: args['position'], limit: args['limit'] ?? 100 })],
    ['replay', (runner, args) => runner.inspector.replay(args['stream'])],
    ['drop_snapshots', async (runner, args) => ({ dropped: await runner.inspector.dropSnapshots(args['category'], args['id']) })],
    ['cloud_event', (runner, args) => runner.cloudEvent(args)],
  ])

  #runtime!: Runtime
  #host!: Host

  constructor(
    readonly store: MessageStore,
    readonly buildRuntime: (store: MessageStore) => Runtime,
    readonly projection: Projection<any>,
    readonly options: RuntimeRunnerOptions = {},
  ) {}

  cases(): Case[] {
    return loadCases('runtime')
  }

  async run(kase: Case): Promise<void> {
    if (!this.store.clear) throw new ConformanceFailure('The store needs clear() for the runtime suite')
    await this.store.clear()
    this.#runtime = this.buildRuntime(this.store)
    this.#host = new Host(this.#runtime)
    const vars = new Map<string, string>()
    for (const [index, raw] of kase.steps.entries()) await this.runStep(raw, vars, `step ${index + 1}`)
  }

  private async runStep(raw: Args, vars: Map<string, string>, label: string, index?: number): Promise<void> {
    if ('repeat' in raw) {
      const repeat = raw['repeat']
      for (let n = 0; n < repeat.times; n += 1) await this.runStep(repeat.step, vars, `${label} (repeat ${n})`, n)
      return
    }
    const step = substitute(raw, vars, index)
    const [operation, args] = Object.entries(step).find(([key]) => key !== 'expect') ?? []
    const actual = (await this.perform(operation as string, (args as Args) ?? {})) as Args
    if (step['expect']) this.checkStep(operation as string, step['expect'], actual, label)
  }

  private checkStep(operation: string, expected: any, actual: Args, label: string): void {
    const at = `${label} (${operation})`
    if (Array.isArray(expected)) return check(expected, actual, at)
    const expect = { ...expected }
    if (operation === 'contract') {
      for (const key of Object.keys(expect)) if (Array.isArray(expect[key])) expect[key] = [...expect[key]].sort()
    }
    if ('count_at_least' in expect) {
      const minimum = expect['count_at_least']
      delete expect['count_at_least']
      if (actual['count'] < minimum) throw new ConformanceFailure(`${at}: expected at least ${minimum}, got ${actual['count']}`)
    }
    check(expect, actual, at)
  }

  private async perform(operation: string, args: Args): Promise<unknown> {
    const run = RuntimeRunner.#operations.get(operation)
    if (!run) throw new ConformanceFailure(`The runtime suite has no operation ${operation}`)
    return run(this, args)
  }

  private get inspector(): Inspector {
    return new Inspector(this.#runtime)
  }

  private setTime(time: string): void {
    if (!this.options.clock) throw new ConformanceFailure('The runner has no clock: give the clock option to the runner')
    this.options.clock.set(time)
  }

  private async consume(category: string) {
    const runtime = this.#runtime
    const consumer = new Consumer({ messageStore: this.store, category, name: 'conformance' })
    const counts = await consumer.runOnce((message) => runtime.consumeCommand(message))
    return { handled: counts['handled'] ?? 0, skipped: counts['skipped'] ?? 0, unfinished: counts['unfinished'] ?? 0 }
  }

  private async entity(args: Args) {
    const store = this.entityStore(args['category'])
    const fetched = await store.fetch(args['id'], { useCache: false, schemaVersion: args['schema_version'] })
    return { ...store.projection.entity.shape.dump(fetched.entity), version: fetched.version, snapshot_used: fetched.snapshotUsed }
  }

  private async stream(name: string) {
    const types: string[] = []
    let position = 0
    for (;;) {
      const batch = await this.store.readStream(name, { position, batchSize: 500 })
      for (const message of batch) types.push(message.type)
      if (batch.length < 500) return { types, count: types.length }
      position = (batch[batch.length - 1]?.position ?? 0) + 1
    }
  }

  private async writeRaw(args: Args): Promise<null> {
    await this.store.write([{ type: args['type'], data: args['data'] ?? {}, metadata: args['metadata'] ?? {} }], args['stream'])
    return null
  }

  private async compareEntity(id: string) {
    const withSnapshots = await this.entityStore().fetch(id, { useCache: false })
    const full = await this.entityStore().fetch(id, { useCache: false, snapshots: false })
    const shape = this.projection.entity.shape
    const equal =
      JSON.stringify(shape.dump(withSnapshots.entity)) === JSON.stringify(shape.dump(full.entity)) &&
      withSnapshots.commandPosition === full.commandPosition
    return { equal, snapshot_used: withSnapshots.snapshotUsed }
  }

  private async messageAt(args: Args): Promise<MessageData | undefined> {
    const [message] = await this.store.readStream(args['stream'], { position: args['position'], batchSize: 1 })
    return message
  }

  private async cloudEvent(args: Args) {
    const message = await this.messageAt(args)
    return message ? toCloudEvent(message, { source: args['source'] }) : null
  }

  private contract() {
    const exported = contract(this.#runtime) as { commands: { type: string }[]; events: { type: string }[]; presenters: { name: string }[] }
    return {
      commands: exported.commands.map((item) => item.type).sort(),
      events: exported.events.map((item) => item.type).sort(),
      presenters: exported.presenters.map((item) => item.name).sort(),
    }
  }

  private view(name: string, id: string) {
    if (!this.options.readView) throw new ConformanceFailure('The runner needs readView for the view operation')
    this.#runtime.viewNamed(name)
    return this.options.readView(name, id)
  }

  /** Runs the consumers until a run reads no message. */
  private async runHost() {
    const totals: Record<string, number> = {}
    for (let round = 0; round < 50; round += 1) {
      const counts = await this.#host.consume()
      if (Object.values(counts).reduce((sum, value) => sum + value, 0) === 0) break
      for (const [key, value] of Object.entries(counts)) totals[key] = (totals[key] ?? 0) + value
    }
    return Object.fromEntries(['handled', 'skipped', 'applied', 'processed', 'ignored', 'unfinished'].map((key) => [key, totals[key] ?? 0]))
  }

  private entityStore(category?: string): EntityStore<any> {
    if (!category) return new EntityStore(this.store, this.projection, 'account')
    return new EntityStore(this.store, this.#runtime.storeFor(category).projection, category)
  }

  private async send(args: Args) {
    const runtime = this.#runtime
    let remaining = Number(args['interfere'] ?? 0)
    if (remaining > 0) {
      runtime.beforeEntityWrite = async (stream) => {
        if (remaining <= 0) return
        remaining -= 1
        await this.store.write([{ type: 'ledger.test.interference', data: {} }], stream)
      }
    }
    try {
      const metadata = args['time'] ? { commandTime: formatTime(args['time']) } : {}
      return resultHash(
        await runtime.sendCommand(args['type'], { data: args['data'] ?? {}, id: args['id'], mode: args['mode'], metadata }),
      )
    } catch (error) {
      if (error instanceof ConformanceFailure) throw error
      return { status: 'error', error: (error as Error).message }
    } finally {
      runtime.beforeEntityWrite = null
    }
  }
}

const resultHash = (result: Result) => ({
  status: result.status,
  events: result.events.map((event) => event.type),
  reason: result.reason,
  replayed: result.replayed,
  attempts: result.attempts,
})
