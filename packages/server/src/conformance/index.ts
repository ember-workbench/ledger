import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { toCloudEvent } from '../cloud-events.js'
import { contract } from '../contract.js'
import { Consumer, POSITION_TYPE } from '../consumer.js'
import { ConfigurationError, DuplicateMessageIdError, ExpectedVersionError } from '../errors.js'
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
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path}: expected a list, got ${show(actual)}`
    if (expected.length !== actual.length) return `${path}: expected ${expected.length} items, got ${actual.length}: ${show(actual)}`
    for (const [index, item] of expected.entries()) {
      const problem = mismatch(item, actual[index], `${path}[${index}]`)
      if (problem) return problem
    }
    return null
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return `${path}: expected an object, got ${show(actual)}`
    for (const [key, item] of Object.entries(expected)) {
      const problem = mismatch(item, (actual as Record<string, unknown>)[key], `${path}.${key}`)
      if (problem) return problem
    }
    return null
  }
  return expected === actual ? null : `${path}: expected ${show(expected)}, got ${show(actual)}`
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

/** Runs the store suite on a store adapter. */
export class StoreRunner {
  constructor(readonly store: MessageStore) {}

  cases(): Case[] {
    return loadCases('store')
  }

  supported(kase: Case): boolean {
    return (kase.capabilities ?? []).every((capability) => (this.store.capabilities as readonly string[]).includes(capability))
  }

  async run(kase: Case): Promise<void> {
    const vars = new Map<string, string>()
    for (const [index, raw] of kase.steps.entries()) {
      const step = substitute(raw, vars)
      const [operation, args] = Object.entries(step).find(([key]) => key !== 'returns' && key !== 'raises') ?? []
      const label = `step ${index + 1} (${operation})`
      if ('raises' in step) {
        const errorClass = ERRORS[step['raises'] as keyof typeof ERRORS]
        try {
          await this.perform(operation as string, args ?? {})
        } catch (error) {
          if (error instanceof errorClass) continue
          throw error
        }
        throw new ConformanceFailure(`${label}: expected the error ${step['raises']}`)
      }
      const actual = await this.perform(operation as string, args ?? {})
      if ('returns' in step) check(step['returns'], actual, label)
    }
  }

  async perform(operation: string, args: Record<string, any>): Promise<unknown> {
    const store = this.store
    switch (operation) {
      case 'write':
        return store.write(
          args['messages'].map((message: any) => ({ id: message.id, type: message.type, data: message.data ?? {}, metadata: message.metadata ?? {} })),
          args['stream'],
          { expectedVersion: args['expected_version'] ?? null },
        )
      case 'read_stream':
        return (await store.readStream(args['stream'], { position: args['position'], batchSize: args['batch_size'] })).map(messageHash)
      case 'read_category':
        return (
          await store.readCategory(args['category'], {
            position: await this.position(args['position']),
            batchSize: args['batch_size'],
            correlation: args['correlation'],
            consumerGroupMember: args['consumer_group_member'],
            consumerGroupSize: args['consumer_group_size'],
          })
        ).map(messageHash)
      case 'last_message':
        return messageHash(await store.lastMessage(args['stream']))
      case 'stream_version':
        return store.streamVersion(args['stream'])
      case 'message_by_id':
        return messageHash(await store.messageById(args['id']))
      case 'read_by_causation':
        return (await store.readByCausation(args['id'])).map(messageHash)
      case 'group_hash':
        return groupHash(String(args['cardinal_id']))
      case 'time_of': {
        const time = (await store.messageById(args['id']))?.time
        const valid = time instanceof Date && !Number.isNaN(time.getTime())
        return { utc: valid, within_seconds_of_now: valid && Math.abs(Date.now() - time.getTime()) <= 60_000 ? 60 : null }
      }
      case 'concurrent_write':
        return this.concurrentWrite(args)
      case 'late_commit':
        return this.lateCommit(args['category'])
      default:
        throw new ConformanceFailure(`The store suite has no operation ${operation}`)
    }
  }

  private async position(value: unknown): Promise<number | undefined> {
    if (value === undefined || value === null) return undefined
    if (typeof value === 'number') return value
    const after = (value as { after: string }).after
    const message = await this.store.messageById(after)
    if (!message) throw new ConformanceFailure(`No message has the ID ${after}`)
    return message.globalPosition + 1
  }

  private async concurrentWrite(args: Record<string, any>) {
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
    await wroteA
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
  #runtime!: Runtime
  #host!: Host
  readonly #namedHosts = new Map<string, Host>()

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
    this.#namedHosts.clear()
    const vars = new Map<string, string>()
    for (const [index, raw] of kase.steps.entries()) await this.runStep(raw, vars, `step ${index + 1}`)
  }

  private async runStep(raw: Record<string, any>, vars: Map<string, string>, label: string, index?: number): Promise<void> {
    if ('repeat' in raw) {
      const repeat = raw['repeat']
      for (let n = 0; n < repeat.times; n += 1) await this.runStep(repeat.step, vars, `${label} (repeat ${n})`, n)
      return
    }
    const step = substitute(raw, vars, index)
    const [operation, args] = Object.entries(step).find(([key]) => key !== 'expect') ?? []
    const actual = (await this.perform(operation as string, (args as Record<string, any>) ?? {})) as Record<string, any>
    let expect = step['expect']
    if (!expect) return
    if (Array.isArray(expect)) return check(expect, actual, `${label} (${operation})`)
    expect = { ...expect }
    if (operation === 'contract') {
      for (const key of Object.keys(expect)) if (Array.isArray(expect[key])) expect[key] = [...expect[key]].sort()
    }
    if ('count_at_least' in expect) {
      const minimum = expect['count_at_least']
      delete expect['count_at_least']
      if (actual['count'] < minimum) throw new ConformanceFailure(`${label} (${operation}): expected at least ${minimum}, got ${actual['count']}`)
    }
    check(expect, actual, `${label} (${operation})`)
  }

  private async perform(operation: string, args: Record<string, any>): Promise<unknown> {
    const runtime = this.#runtime
    switch (operation) {
      case 'send':
        return this.send(args)
      case 'time':
        if (!this.options.clock) throw new ConformanceFailure('The runner has no clock: give the clock option to the runner')
        this.options.clock.set(args as unknown as string)
        return undefined
      case 'consume': {
        const consumer = new Consumer({ messageStore: this.store, category: args['category'], name: 'conformance' })
        const counts = await consumer.runOnce((message) => runtime.consumeCommand(message))
        return { handled: counts['handled'] ?? 0, skipped: counts['skipped'] ?? 0, unfinished: counts['unfinished'] ?? 0 }
      }
      case 'result':
        return resultHash(await runtime.result(args['id']))
      case 'entity': {
        const store = this.entityStore(args['category'])
        const fetched = await store.fetch(args['id'], { useCache: false, schemaVersion: args['schema_version'] })
        return { ...store.projection.entity.shape.dump(fetched.entity), version: fetched.version, snapshot_used: fetched.snapshotUsed }
      }
      case 'present':
        return runtime.present(args['name'], args['id'])
      case 'stream': {
        const messages: MessageData[] = []
        let position = 0
        for (;;) {
          const batch = await this.store.readStream(args['name'], { position, batchSize: 500 })
          messages.push(...batch)
          if (batch.length < 500) break
          position = (batch[batch.length - 1]?.position ?? 0) + 1
        }
        return { types: messages.map((message) => message.type), count: messages.length }
      }
      case 'write_raw':
        await this.store.write([{ type: args['type'], data: args['data'] ?? {}, metadata: args['metadata'] ?? {} }], args['stream'])
        return null
      case 'compare_entity': {
        const withSnapshots = await this.entityStore().fetch(args['id'], { useCache: false })
        const full = await this.entityStore().fetch(args['id'], { useCache: false, snapshots: false })
        const shape = this.projection.entity.shape
        const equal =
          JSON.stringify(shape.dump(withSnapshots.entity)) === JSON.stringify(shape.dump(full.entity)) &&
          withSnapshots.commandPosition === full.commandPosition
        return { equal, snapshot_used: withSnapshots.snapshotUsed }
      }
      case 'causation': {
        const [message] = await this.store.readStream(args['stream'], { position: args['position'], batchSize: 1 })
        return message?.metadata ?? {}
      }
      case 'contract': {
        const exported = contract(runtime) as { commands: { type: string }[]; events: { type: string }[]; presenters: { name: string }[] }
        return {
          commands: exported.commands.map((item) => item.type).sort(),
          events: exported.events.map((item) => item.type).sort(),
          presenters: exported.presenters.map((item) => item.name).sort(),
        }
      }
      case 'run_host':
        return this.runHost(args)
      case 'rewind':
        await this.hostOf(args).rewind(args['name'])
        return null
      case 'shared_position':
        return this.sharedPosition(args['stream'], args['message'])
      case 'view':
        if (!this.options.readView) throw new ConformanceFailure('The runner needs readView for the view operation')
        runtime.viewNamed(args['name'])
        return this.options.readView(args['name'], args['id'])
      case 'rebuild_view':
        return { applied: await runtime.rebuildView(args['name']) }
      case 'clock':
        return runtime.tick(args['name'], new Date(args['at']))
      case 'streams':
        return new Inspector(runtime).streams(args['category'])
      case 'read':
        return new Inspector(runtime).read(args['name'], { position: args['position'], limit: args['limit'] ?? 100 })
      case 'replay':
        return new Inspector(runtime).replay(args['stream'])
      case 'drop_snapshots':
        return { dropped: await new Inspector(runtime).dropSnapshots(args['category'], args['id']) }
      case 'cloud_event': {
        const [message] = await this.store.readStream(args['stream'], { position: args['position'], batchSize: 1 })
        return message ? toCloudEvent(message, { source: args['source'] }) : null
      }
      default:
        throw new ConformanceFailure(`The runtime suite has no operation ${operation}`)
    }
  }

  /** The host of a step: the host of the case, or a member of a group. A member with a name in `host` goes on. */
  private hostOf(args: Record<string, any>): Host {
    if (args['size'] === undefined) return this.#host
    const host = this.#namedHosts.get(args['host']) ?? new Host(this.#runtime, { groupMember: args['member'], groupSize: args['size'] })
    if (args['host'] !== undefined) this.#namedHosts.set(args['host'], host)
    return host
  }

  /** Writes the global position of a message to a stream, in the form of Ledger 0.1. */
  private async sharedPosition(stream: string, id: string): Promise<null> {
    const message = await this.store.messageById(id)
    if (!message) throw new ConformanceFailure(`No message has the ID ${id}`)
    await this.store.write([{ type: POSITION_TYPE, data: { position: message.globalPosition } }], stream)
    return null
  }

  /** Runs the consumers of a host until a run reads no message. A member that the group does not have gives an error. */
  private async runHost(args: Record<string, any>) {
    let host: Host
    try {
      host = this.hostOf(args)
    } catch (error) {
      if (error instanceof ConfigurationError) return { status: 'error', error: error.message }
      throw error
    }
    const totals: Record<string, number> = {}
    for (let round = 0; round < 50; round += 1) {
      const counts = await host.consume()
      if (Object.values(counts).reduce((sum, value) => sum + value, 0) === 0) break
      for (const [key, value] of Object.entries(counts)) totals[key] = (totals[key] ?? 0) + value
    }
    return Object.fromEntries(['handled', 'skipped', 'applied', 'processed', 'ignored', 'unfinished'].map((key) => [key, totals[key] ?? 0]))
  }

  private entityStore(category?: string): EntityStore<any> {
    if (!category) return new EntityStore(this.store, this.projection, 'account')
    return new EntityStore(this.store, this.#runtime.storeFor(category).projection, category)
  }

  private async send(args: Record<string, any>) {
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
