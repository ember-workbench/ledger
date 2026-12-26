import { Cache } from './cache.js'
import type { Clock } from './clock.js'
import { ClockContext } from './clock.js'
import { Consumer } from './consumer.js'
import { ConfigurationError, DuplicateMessageIdError, ExpectedVersionError, UnknownMessageTypeError } from './errors.js'
import type { Handler } from './handler.js'
import { jsonCopy, type JsonObject, type MessageData, type NewMessage } from './message-data.js'
import { followMetadata, formatTime, toNewMessage, type CommandType, type Message } from './message.js'
import type { MessageStore, MessageWriter } from './message-store.js'
import type { Presenter } from './presenter.js'
import type { Process } from './process.js'
import { commandTopic, entityTopic, nullPublisher, type Publisher } from './publisher.js'
import { newResult, resultJson, type Result } from './result.js'
import { EntityStore, type Fetched, SNAPSHOT_TYPE } from './store.js'
import { categoryOf, commandStream, entityCategory, idOf, streamName } from './stream-name.js'
import type { View } from './view.js'

export const HANDLED_TYPE = 'ledger.handled'
export const RESERVED_TYPE = 'ledger.reserved'
export const INTERNAL_TYPES: readonly string[] = [HANDLED_TYPE, RESERVED_TYPE, SNAPSHOT_TYPE]

export type ConsumeOutcome = 'handled' | 'skipped' | 'ignored' | 'unfinished'

export interface RuntimeOptions {
  messageStore: MessageStore
  handlers: Handler<any>[]
  presenters?: Presenter[]
  views?: View[]
  processes?: Process[]
  clocks?: Clock[]
  publisher?: Publisher
  clock?: () => Date
  maxAttempts?: number
  cache?: Cache
  snapshots?: boolean
}

export interface SendOptions {
  data?: JsonObject
  /** The message ID: give the client ID of the request (check 1). */
  id?: string | null
  mode?: 'direct' | 'async'
  metadata?: JsonObject
}

/**
 * Sends commands, handles them, and gives their results.
 *
 * Each command goes through four idempotence checks. A handler cannot turn them off:
 *
 * 1. The message ID. The store refuses a second command with the same ID. The runtime gives the
 *    result of the first command.
 * 2. The command position. Each handled command writes a `ledger.handled` marker with the events,
 *    and the entity keeps the position of its last handled command. A command at or before that
 *    position does not run again. A direct command first handles the earlier commands of its
 *    entity, in the order of its command stream.
 * 3. Reservation streams. A command with a business key writes `<category>-<key>` with expected
 *    version -1. A second command with the same key is rejected.
 * 4. The expected version. The events of a command are written with the version of the entity
 *    that the handler read. On a conflict, the handler runs again, up to `maxAttempts` times.
 */
export class Runtime {
  readonly messageStore: MessageStore
  readonly handlers: Handler<any>[]
  readonly presenters: Map<string, Presenter>
  readonly views: View[]
  readonly processes: Process[]
  readonly clocks: Clock[]
  readonly publisher: Publisher
  readonly clock: () => Date
  readonly maxAttempts: number
  readonly cache: Cache
  readonly snapshots: boolean
  /** A test hook: it gets the stream name before each write of the events of a command. */
  beforeEntityWrite: ((stream: string) => void | Promise<void>) | null = null

  readonly #commands = new Map<string, [Handler<any>, CommandType<any>]>()
  readonly #stores = new Map<string, EntityStore<any>>()

  constructor(options: RuntimeOptions) {
    this.messageStore = options.messageStore
    this.handlers = options.handlers
    this.presenters = new Map((options.presenters ?? []).map((presenter) => [presenter.name, presenter]))
    this.views = options.views ?? []
    this.processes = options.processes ?? []
    this.clocks = options.clocks ?? []
    this.publisher = options.publisher ?? nullPublisher
    this.clock = options.clock ?? (() => new Date())
    this.maxAttempts = options.maxAttempts ?? 3
    this.cache = options.cache ?? new Cache()
    this.snapshots = options.snapshots ?? true
    this.#addCommands()
    this.#checkInlineViews()
  }

  #addCommands(): void {
    for (const handler of this.handlers) {
      for (const [type, [commandType]] of handler.handlers) this.#commands.set(type, [handler, commandType])
    }
  }

  #checkInlineViews(): void {
    if (this.views.some((item) => item.inline) && typeof this.messageStore.transaction !== 'function') {
      throw new ConfigurationError('Inline views need a message store with transactions')
    }
  }

  get commandTypes(): CommandType<any>[] {
    return [...this.#commands.values()].map(([, commandType]) => commandType)
  }

  commandType(type: string): CommandType<any> {
    return this.#entry(type)[1]
  }

  storeFor(category: string): EntityStore<any> {
    let store = this.#stores.get(category)
    if (!store) {
      const handler = this.handlers.find((item) => item.category === category)
      if (!handler) throw new ConfigurationError(`No handler has the category ${category}`)
      store = new EntityStore(this.messageStore, handler.projection, category, this.cache, this.snapshots)
      this.#stores.set(category, store)
    }
    return store
  }

  /** Sends a command: a message, or a type and its data in the stored form. */
  async sendCommand(command: Message<any> | string, options: SendOptions = {}): Promise<Result> {
    const message = typeof command === 'string' ? this.#build(command, options.data ?? {}) : command
    const commandType = this.commandType(message.type)
    const mode = options.mode ?? commandType.mode
    const stored = this.#stored(message, options)
    const stream = commandStream(commandType.category ?? '', commandType.entityId(message))

    if (!(await this.#writeOnce(stored, stream))) return { ...(await this.result(stored.id)), replayed: true }

    const written = await this.messageStore.messageById(stored.id)
    if (!written) throw new ConfigurationError(`The command ${stored.id} was not read after its write`)
    if (mode === 'async') return newResult(written.id, 'pending')

    const [outcome, attempts] = await this.#handleThrough(written)
    const final = { ...(await this.result(written.id)), attempts }
    return outcome === 'unfinished' ? { ...final, status: 'unfinished' } : final
  }

  /** Writes a command. Gives false when the store has its message ID already (check 1). */
  async #writeOnce(command: Required<NewMessage>, stream: string): Promise<boolean> {
    try {
      await this.messageStore.write([command], stream)
      return true
    } catch (error) {
      if (error instanceof DuplicateMessageIdError) return false
      throw error
    }
  }

  /** The stored form of a command to send, with its message ID and its time. */
  #stored(message: Message<any>, options: SendOptions): Required<NewMessage> {
    const stored = toNewMessage(message)
    if (options.id) stored.id = options.id
    stored.metadata = { ...stored.metadata, ...(options.metadata ?? {}) }
    stored.metadata['commandTime'] = formatTime((stored.metadata['commandTime'] as string | undefined) ?? this.clock())
    return stored
  }

  /** The result of a command, from the message store. */
  async result(commandId: string): Promise<Result> {
    const command = await this.messageStore.messageById(commandId)
    if (!command) return newResult(commandId, 'not_found')
    const entityStream = this.#entityStreamOf(command)
    const caused = (await this.messageStore.readByCausation(commandId)).filter((message) => message.streamName === entityStream)
    const handled = caused.find((message) => message.type === HANDLED_TYPE)
    if (!handled) return newResult(commandId, 'pending')
    return newResult(commandId, handled.data['status'] as Result['status'], {
      reason: (handled.data['reason'] as string | undefined) ?? null,
      events: caused.filter((message) => !INTERNAL_TYPES.includes(message.type)),
    })
  }

  /** Handles a command that a consumer read from a command stream. */
  async consumeCommand(command: MessageData): Promise<ConsumeOutcome> {
    if (!this.#commands.has(command.type)) return 'ignored'
    const store = this.storeFor(entityCategory(categoryOf(command.streamName)))
    const { commandPosition } = await store.fetch(idOf(command.streamName) ?? '')
    if (commandPosition >= command.position) return 'skipped'
    const [outcome] = await this.#handleThrough(command)
    return outcome === 'done' ? 'handled' : 'unfinished'
  }

  /** Runs a presenter on an entity. */
  async present(name: string, id: string): Promise<Record<string, unknown>> {
    const presenter = this.presenters.get(name)
    if (!presenter) throw new ConfigurationError(`No presenter is named ${name}`)
    const { entity } = await this.storeFor(presenter.category).fetch(id)
    return presenter.present(entity, this.clock())
  }

  /** Applies one message to a view. Gives `applied`, or `ignored` when the view has no function for its type. */
  async applyView(view: View, message: MessageData, transaction: MessageWriter | null = null): Promise<'applied' | 'ignored'> {
    return (await view.call(message, { runtime: this, transaction })) ? 'applied' : 'ignored'
  }

  /** Gives one message to a process. Gives `processed`, or `ignored` when the process has no function for its type. */
  async runProcess(process: Process, message: MessageData): Promise<'processed' | 'ignored'> {
    return (await process.call(this, message)) ? 'processed' : 'ignored'
  }

  /** Runs a clock for the interval that has the time `now`. Gives the counts of the commands sent and replayed. */
  async tick(clock: Clock | string, now: Date = this.clock()): Promise<{ sent: number; replayed: number }> {
    const found = typeof clock === 'string' ? this.clockNamed(clock) : clock
    const context = new ClockContext(this, found, found.slot(now))
    await found.tick(context.now, context)
    return { sent: context.results.length, replayed: context.results.filter((result) => result.replayed).length }
  }

  /**
   * Clears a view and applies each event of its categories again, in order. For an async view,
   * the position of its consumer moves to the last message, so the host goes on from there.
   * Gives the count of the events that a function took.
   *
   * The rebuild runs in one transaction when the message store has transactions. Run it when no
   * command is handled: events that a transaction commits during the rebuild can be missing from
   * the view.
   */
  async rebuildView(name: string): Promise<number> {
    const found = this.viewNamed(name)
    if (typeof this.messageStore.transaction === 'function') {
      return this.messageStore.transaction((writer) => this.#rebuild(found, writer))
    }
    return this.#rebuild(found, null)
  }

  viewNamed(name: string): View {
    return this.#named(this.views, name, 'view')
  }

  processNamed(name: string): Process {
    return this.#named(this.processes, name, 'process')
  }

  clockNamed(name: string): Clock {
    return this.#named(this.clocks, name, 'clock')
  }

  #named<T extends { name: string }>(items: T[], name: string, kind: string): T {
    const found = items.find((item) => item.name === name)
    if (!found) throw new ConfigurationError(`No ${kind} is named ${name}`)
    return found
  }

  async #rebuild(found: View, writer: MessageWriter | null): Promise<number> {
    await found.clear({ runtime: this, transaction: writer })
    let applied = 0
    for (const category of found.reads) {
      const { count, last } = await this.#applyCategory(found, category, writer)
      applied += count
      if (!found.inline) {
        await new Consumer({ messageStore: this.messageStore, category, name: found.name }).seek(last, writer ?? this.messageStore)
      }
    }
    return applied
  }

  /** Applies each message of a category to a view. `last` is the global position of the last one (0: no messages). */
  async #applyCategory(found: View, category: string, writer: MessageWriter | null): Promise<{ count: number; last: number }> {
    let count = 0
    let last = 0
    for (;;) {
      const options = { position: last + 1, batchSize: 1000 }
      const batch = writer?.readCategory ? await writer.readCategory(category, options) : await this.messageStore.readCategory(category, options)
      for (const message of batch) if ((await this.applyView(found, message, writer)) === 'applied') count += 1
      if (batch.length > 0) last = batch[batch.length - 1]!.globalPosition
      if (batch.length < 1000) return { count, last }
    }
  }

  #entry(type: string): [Handler<any>, CommandType<any>] {
    const entry = this.#commands.get(type)
    if (!entry) throw new UnknownMessageTypeError(`No handler handles the command ${type}`)
    return entry
  }

  #build(type: string, data: JsonObject): Message<any> {
    const commandType = this.commandType(type)
    return commandType.create(commandType.shape.load(data))
  }

  #entityStreamOf(command: MessageData): string {
    return streamName(entityCategory(categoryOf(command.streamName)), idOf(command.streamName) ?? '')
  }

  /** Handles the commands of one entity in order, up to and including `command` (check 2). */
  async #handleThrough(command: MessageData): Promise<['done' | 'unfinished', number]> {
    const category = entityCategory(categoryOf(command.streamName))
    const entityId = idOf(command.streamName) ?? ''
    const store = this.storeFor(category)
    let attempts = 0
    let conflicts = 0
    for (;;) {
      const fetched = await store.fetch(entityId)
      const next = await this.#nextCommand(command, fetched.commandPosition)
      if (!next) return ['done', attempts]
      attempts += 1
      try {
        await this.#handleOne(next, fetched, store, entityId)
      } catch (error) {
        if (!(error instanceof ExpectedVersionError)) throw error
        conflicts += 1
        if (conflicts >= this.maxAttempts) return ['unfinished', attempts]
      }
    }
  }

  /** The command after the position `handled` in the command stream of `last`. Null when `last` is handled. */
  async #nextCommand(last: MessageData, handled: number): Promise<MessageData | null> {
    if (handled >= last.position) return null
    const [next] = await this.messageStore.readStream(last.streamName, { position: handled + 1, batchSize: 1 })
    return next ?? null
  }

  async #handleOne(stored: MessageData, { entity, version }: Fetched<unknown>, store: EntityStore<any>, entityId: string) {
    const [handler, commandType] = this.#entry(stored.type)
    const command = commandType.build(stored)
    const outcome = (await this.#reserve(command, commandType)) ?? (await handler.call(command, entity))

    const entityStream = store.streamName(entityId)
    const messages: NewMessage[] = outcome.events.map((event) => {
      const data = toNewMessage(event)
      return { ...data, metadata: { ...followMetadata(command), ...data.metadata } }
    })
    messages.push({
      type: HANDLED_TYPE,
      data: Object.fromEntries(
        Object.entries({ commandId: command.id, commandType: command.type, status: outcome.status, reason: outcome.reason }).filter(
          ([, value]) => value !== null,
        ),
      ),
      metadata: followMetadata(command),
    })
    await this.beforeEntityWrite?.(entityStream)
    const newVersion = await this.#writeEvents(messages, entityStream, version, store.category)
    await this.#publish(command.id ?? '', entityStream, newVersion)
  }

  /**
   * Writes the events of a command. The inline views of the category apply them in the same
   * transaction: when a view fails, no event is written.
   */
  async #writeEvents(messages: NewMessage[], entityStream: string, version: number | null, category: string): Promise<number> {
    const inline = this.views.filter((item) => item.inline && item.reads.includes(category))
    const options = { expectedVersion: version ?? -1 }
    if (inline.length === 0 || !this.messageStore.transaction) return this.messageStore.write(messages, entityStream, options)
    return this.messageStore.transaction(async (writer) => {
      const newVersion = await writer.write(messages, entityStream, options)
      const stored = this.#storedForm(messages, entityStream, version)
      for (const item of inline) for (const message of stored) await this.applyView(item, message, writer)
      return newVersion
    })
  }

  /** The messages as a read gives them, before the commit. They have no global position (0). */
  #storedForm(messages: NewMessage[], entityStream: string, version: number | null): MessageData[] {
    const time = this.clock()
    const start = version === null ? 0 : version + 1
    return messages.map((message, index) => ({
      id: message.id ?? '',
      type: message.type,
      streamName: entityStream,
      position: start + index,
      globalPosition: 0,
      data: jsonCopy(message.data ?? {}),
      metadata: jsonCopy(message.metadata ?? {}),
      time,
    }))
  }

  /** Check 3. Gives the rejection when another command holds the business key, or null. */
  async #reserve(command: Message<any>, commandType: CommandType<any>) {
    const reservation = commandType.reservation
    if (!reservation) return null
    const stream = streamName(reservation.category, String((command.data as Record<string, unknown>)[reservation.field]))
    const marker = { type: RESERVED_TYPE, data: { commandId: command.id, commandType: command.type }, metadata: followMetadata(command) }
    try {
      await this.messageStore.write([marker], stream, { expectedVersion: -1 })
      return null
    } catch (error) {
      if (!(error instanceof ExpectedVersionError)) throw error
      const [owner] = await this.messageStore.readStream(stream, { batchSize: 1 })
      if (owner && owner.data['commandId'] === command.id) return null
      const event = reservation.rejection.follow(command, { reason: reservation.reason })
      return { events: [event], status: 'rejected' as const, reason: reservation.reason }
    }
  }

  async #publish(commandId: string, entityStream: string, version: number): Promise<void> {
    try {
      await this.publisher.publish(commandTopic(commandId), resultJson(await this.result(commandId)))
      await this.publisher.publish(entityTopic(entityStream), { stream: entityStream, version: String(version) })
    } catch (error) {
      console.warn(`[ledger] publish failed: ${(error as Error).message}`)
    }
  }
}
