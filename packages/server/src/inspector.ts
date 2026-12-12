import type { MessageData } from './message-data.js'
import type { MessageStore } from './message-store.js'
import type { Runtime } from './runtime.js'
import { SNAPSHOT_TYPE } from './store.js'
import { categoryOf, idOf, snapshotStream } from './stream-name.js'

export const DROPPED_TYPE = 'ledger.snapshot_dropped'

/** The wire form of one message. Positions are strings. */
export interface MessageJson {
  id: string
  type: string
  streamName: string
  position: string
  globalPosition: string
  time: string | null
  data: Record<string, unknown>
  metadata: Record<string, unknown>
}

export interface StreamSummary {
  streamName: string
  version: string
  /** The type of the last message. */
  type: string
  /** The time of the last message. */
  time: string | null
}

export interface ReplayRow {
  position: string
  type: string
  entity: Record<string, unknown>
}

export function messageJson(message: MessageData): MessageJson {
  return {
    id: message.id,
    type: message.type,
    streamName: message.streamName,
    position: String(message.position),
    globalPosition: String(message.globalPosition),
    time: message.time ? message.time.toISOString() : null,
    data: message.data,
    metadata: message.metadata,
  }
}

/**
 * Reads the message store for people: the CLI and the inspect routes use it. Each method gives
 * the wire form, with positions and versions as strings.
 *
 *   const inspector = new Inspector(runtime)
 *   await inspector.streams('account')        // [{ streamName: 'account-1', version: '3', ... }]
 *   await inspector.read('account-1')         // the messages of a stream
 *   await inspector.replay('account-1')       // the entity after each message
 *   await inspector.dropSnapshots('account')  // the store does not use the snapshots after this
 *
 * `streams` and a read of a category read the whole category. Use them on a test database, or
 * with a category that is not large.
 */
export class Inspector {
  constructor(
    readonly runtime: Runtime,
    readonly batchSize = 1000,
  ) {}

  get messageStore(): MessageStore {
    return this.runtime.messageStore
  }

  /** The streams of a category, in the order of their first message. */
  async streams(category: string): Promise<StreamSummary[]> {
    const found = new Map<string, MessageData>()
    for (let position = 1; ; ) {
      const batch = await this.messageStore.readCategory(category, { position, batchSize: this.batchSize })
      for (const message of batch) found.set(message.streamName, message)
      if (batch.length < this.batchSize) break
      position = batch[batch.length - 1]!.globalPosition + 1
    }
    return [...found.values()].map((last) => ({
      streamName: last.streamName,
      version: String(last.position),
      type: last.type,
      time: last.time ? last.time.toISOString() : null,
    }))
  }

  /** The messages of a stream from a position, or of a category from a global position when the name has no "-". */
  async read(name: string, options: { position?: number | null; limit?: number } = {}): Promise<MessageJson[]> {
    const limit = options.limit ?? 100
    const messages = name.includes('-')
      ? await this.messageStore.readStream(name, { position: options.position ?? 0, batchSize: limit })
      : await this.messageStore.readCategory(name, { position: options.position ?? 1, batchSize: limit })
    return messages.map(messageJson)
  }

  /** The entity of an entity stream after each message, with no cache and no snapshot. */
  async replay(stream: string): Promise<ReplayRow[]> {
    const store = this.runtime.storeFor(categoryOf(stream))
    const pairs = await store.replay(idOf(stream) ?? '')
    return pairs.map(([message, entity]) => ({ position: String(message.position), type: message.type, entity }))
  }

  /**
   * Writes a ledger.snapshot_dropped message to each snapshot stream of the category, or of one
   * entity, that ends with a snapshot. The store then reads the full stream, and writes a new
   * snapshot. Gives the count of the streams.
   */
  async dropSnapshots(category: string, id?: string | null): Promise<number> {
    const streams = id
      ? [snapshotStream(category, id)]
      : (await this.streams(categoryOf(snapshotStream(category, 'id')))).map((row) => row.streamName)
    let count = 0
    for (const stream of streams) {
      const last = await this.messageStore.lastMessage(stream)
      if (last?.type !== SNAPSHOT_TYPE) continue
      await this.messageStore.write([{ type: DROPPED_TYPE, data: { version: last.data['version'] } }], stream)
      count += 1
    }
    return count
  }

  /** The answer of the inspect route of a stream: the messages, and the replay when the stream is the stream of an entity of a handler. */
  async streamDocument(name: string, options: { position?: number | null; limit?: number } = {}) {
    const category = categoryOf(name)
    const isEntity = this.runtime.handlers.some((handler) => handler.category === category)
    return {
      streamName: name,
      messages: await this.read(name, options),
      entities: isEntity ? await this.replay(name) : null,
    }
  }

  /** The answer of the inspect route of a category. */
  async categoryDocument(category: string) {
    return { category, streams: await this.streams(category) }
  }
}
