import { Host } from './host.js'
import type { Handler } from './handler.js'
import { uuid5 } from './ids.js'
import { type MessageData } from './message-data.js'
import { formatTime, toNewMessage, type Message } from './message.js'
import type { Projection } from './projection.js'
import { MemoryPublisher } from './publisher.js'
import type { Result } from './result.js'
import { Runtime, type RuntimeOptions, type SendOptions } from './runtime.js'
import { MemoryStore } from './stores/memory.js'
import { parseTime } from './time.js'

/** The result of a handler on its own. */
export interface HandlerResult<D> {
  events: Message<any>[]
  types: string[]
  status: 'accepted' | 'rejected'
  reason: string | null
  entity: D
}

const isStored = (value: Message<any> | MessageData): value is MessageData => !('messageType' in value)

const storedForm = (event: Message<any> | MessageData): MessageData =>
  isStored(event)
    ? event
    : {
        ...toNewMessage(event),
        streamName: event.streamName ?? '',
        position: event.position ?? 0,
        globalPosition: event.globalPosition ?? 0,
        time: event.time ?? controls.time(),
      }

/** Applies events (messages or their stored form) to a new entity, or to `entity`. */
export function project<D>(projection: Projection<D>, events: (Message<any> | MessageData)[], entity: D = projection.entity.create()): D {
  for (const event of events) projection.call(entity, storedForm(event))
  return entity
}

/**
 * Given events, when a command: runs the handler of the command on the entity of the events. It
 * uses no message store, and the idempotence checks do not run. `time` is the time of the command
 * (`h.time`).
 *
 *   const result = await handle(accountHandler, Deposit.create({ accountId: '1', depositId: 'd', amount: 5 }), {
 *     given: [AccountOpened.create({ accountId: '1', customerId: 'c' })],
 *   })
 *   expect(result.types).toEqual(['Deposited'])
 */
export async function handle<D>(
  handler: Handler<D>,
  command: Message<any>,
  options: { given?: (Message<any> | MessageData)[]; time?: Date | string } = {},
): Promise<HandlerResult<D>> {
  if (options.time !== undefined) command.metadata['commandTime'] = formatTime(options.time)
  const shape = handler.projection.entity.shape
  const entity = project(handler.projection, options.given ?? [])
  const copy = shape.load(structuredClone(shape.dump(entity)))
  const outcome = await handler.call(command, copy)
  return {
    events: outcome.events,
    types: outcome.events.map((event) => event.type),
    status: outcome.status,
    reason: outcome.reason,
    entity: project(handler.projection, outcome.events, entity),
  }
}

/** Example data, the same in each run. */
export const controls = {
  /** A UUID for a name: the same name gives the same UUID. */
  id: (name = 'example'): string => uuid5(`controls/${name}`),
  time: (offsetSeconds = 0): Date => new Date(Date.UTC(2026, 0, 1) + offsetSeconds * 1000),
  messageData(values: Partial<MessageData> = {}): MessageData {
    const streamName = values.streamName ?? `example-${controls.id()}`
    const position = values.position ?? 0
    return {
      id: controls.id(`${streamName}/${position}`),
      type: 'Example',
      data: {},
      metadata: {},
      globalPosition: 0,
      time: controls.time(),
      ...values,
      streamName,
      position,
    }
  },
}

/**
 * A clock substitute: a fixed time that a test moves. Give `clock.now` to the runtime.
 *
 *   const clock = new FixedClock('2026-01-01T00:00:00Z')
 *   const runtime = new Runtime({ ..., clock: clock.now })
 *   clock.advance(60)
 */
export class FixedClock {
  #time: Date

  constructor(time: Date | string = controls.time()) {
    this.#time = typeof time === 'string' ? parseTime(time) : new Date(time)
  }

  readonly now = (): Date => new Date(this.#time)

  advance(seconds: number): Date {
    this.#time = new Date(this.#time.getTime() + seconds * 1000)
    return this.now()
  }

  set(time: Date | string): Date {
    this.#time = typeof time === 'string' ? parseTime(time) : new Date(time)
    return this.now()
  }
}

/**
 * Given/when/then on a runtime with a memory store and a fixed clock.
 *
 *   const harness = new Harness({ handlers: [accountHandler], views: [balances] })
 *   await harness.given('account-1', AccountOpened.create({ accountId: '1', customerId: 'c' }))
 *   const result = await harness.when(Deposit.create({ accountId: '1', depositId: 'd', amount: 5 }))
 *   await harness.settle()
 *   expect(await harness.types('account-1')).toEqual(['AccountOpened', 'Deposited', 'ledger.handled'])
 */
export class Harness {
  readonly messageStore = new MemoryStore()
  readonly publisher = new MemoryPublisher()
  readonly clock: FixedClock
  readonly runtime: Runtime
  readonly host: Host

  constructor(options: Omit<RuntimeOptions, 'messageStore' | 'clock' | 'publisher'> & { clock?: FixedClock }) {
    const { clock, ...runtimeOptions } = options
    this.clock = clock ?? new FixedClock()
    this.runtime = new Runtime({ ...runtimeOptions, messageStore: this.messageStore, clock: this.clock.now, publisher: this.publisher })
    this.host = new Host(this.runtime)
  }

  /** Writes events to a stream, with no handler. */
  async given(streamName: string, ...events: (Message<any> | MessageData)[]): Promise<this> {
    await this.messageStore.write(
      events.map((event) => (isStored(event) ? { id: event.id, type: event.type, data: event.data, metadata: event.metadata } : toNewMessage(event))),
      streamName,
    )
    return this
  }

  /** Sends a command. Gives its result. */
  when(command: Message<any>, options: SendOptions = {}): Promise<Result> {
    return this.runtime.sendCommand(command, options)
  }

  /** Runs the consumers of the host until a run reads no message. Gives the counts of the outcomes. */
  async settle(rounds = 50): Promise<Record<string, number>> {
    const totals: Record<string, number> = {}
    for (let round = 0; round < rounds; round += 1) {
      const counts = await this.host.consume()
      if (Object.values(counts).reduce((sum, value) => sum + value, 0) === 0) break
      for (const [key, value] of Object.entries(counts)) totals[key] = (totals[key] ?? 0) + value
    }
    return totals
  }

  messages(streamName: string): Promise<MessageData[]> {
    return this.messageStore.readStream(streamName)
  }

  async types(streamName: string): Promise<string[]> {
    return (await this.messages(streamName)).map((message) => message.type)
  }

  /** The entity of a category and an ID, read with no cache. */
  async entity<D = any>(category: string, id: string): Promise<D> {
    const { entity } = await this.runtime.storeFor(category).fetch(id, { useCache: false })
    return entity as D
  }
}
