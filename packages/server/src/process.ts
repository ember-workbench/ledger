import { ConfigurationError } from './errors.js'
import { uuid5 } from './ids.js'
import type { MessageData } from './message-data.js'
import { followMetadata, type EventType, type Message } from './message.js'
import type { Result } from './result.js'
import type { Runtime } from './runtime.js'
import { idOf } from './stream-name.js'

/** A category that a process reads. `correlation` reads only the events with a `correlationStreamName` of that category. */
export interface ProcessSource {
  category: string
  correlation?: string | null
}

export interface ProcessSendOptions {
  /** The correlation stream. The default is the correlation of the event, or the stream of the event. */
  correlation?: string
  /** The key of the deterministic ID. The default is the index of the command in the function. */
  key?: string | number
  mode?: 'direct' | 'async'
}

/** What a process function gets. */
export class ProcessContext {
  #index = 0

  constructor(
    readonly runtime: Runtime,
    readonly process: Process,
    readonly event: Message<any>,
  ) {}

  /** The correlation stream of the event, or the stream of the event. */
  get correlationStream(): string {
    return String(this.event.metadata['correlationStreamName'] ?? this.event.streamName ?? '')
  }

  /** The ID of the correlation stream: for example the transfer ID. */
  get correlationId(): string {
    return idOf(this.correlationStream) ?? ''
  }

  /** Sends a command with a deterministic ID. Gives its result. */
  async sendCommand(command: Message<any>, options: ProcessSendOptions = {}): Promise<Result> {
    const key = options.key ?? this.#index
    this.#index += 1
    const id = uuid5(`process/${this.process.name}/${this.event.id}/${key}`)
    const metadata = { ...followMetadata(this.event), ...command.metadata, correlationStreamName: options.correlation ?? this.correlationStream }
    return this.runtime.sendCommand(command, { id, metadata, ...(options.mode ? { mode: options.mode } : {}) })
  }

  /** Reads an entity. */
  async fetch<D = any>(category: string, id: string): Promise<D> {
    const { entity } = await this.runtime.storeFor(category).fetch(id)
    return entity as D
  }
}

type ProcessFunction<E> = (event: Message<E>, context: ProcessContext) => unknown

/**
 * A process: a handler of events that sends commands. Its state is an entity with its own
 * stream, for example `transfer-<id>`, that its own commands change.
 *
 *   const transfers = defineProcess({ name: 'transfer', reads: ['transfer', { category: 'account', correlation: 'transfer' }] })
 *     .on(TransferStarted, (started, p) =>
 *       p.sendCommand(Withdraw.create({ accountId: started.data.sourceId, withdrawalId: started.data.transferId, amount: started.data.amount })))
 *
 * The host runs a consumer for each category that the process reads, named after the process.
 * Each command gets a deterministic ID from the process name, the event ID and a key: by default
 * the index of the command in the function. When the process gets an event again, it sends the
 * same IDs, and the runtime replays the first results.
 */
export class Process {
  readonly name: string
  readonly reads: ProcessSource[]
  readonly handlers = new Map<string, [EventType<any>, ProcessFunction<any>]>()

  constructor(options: { name: string; reads: (string | ProcessSource)[] }) {
    if (!options.name) throw new ConfigurationError('A process needs a name')
    this.name = options.name
    this.reads = options.reads.map((source) => (typeof source === 'string' ? { category: source, correlation: null } : source))
  }

  on<E>(eventType: EventType<E>, fn: ProcessFunction<E>): this {
    this.handlers.set(eventType.type, [eventType, fn])
    return this
  }

  /** Runs the function of the event type. Gives true when a function ran. */
  async call(runtime: Runtime, message: MessageData): Promise<boolean> {
    const entry = this.handlers.get(message.type)
    if (!entry) return false
    const [eventType, fn] = entry
    const event = eventType.build(message)
    await fn(event, new ProcessContext(runtime, this, event))
    return true
  }
}

export const defineProcess = (options: { name: string; reads: (string | ProcessSource)[] }): Process => new Process(options)
