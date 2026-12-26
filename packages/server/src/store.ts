import { Cache, type CacheEntry } from './cache.js'
import type { EntityType } from './entity.js'
import type { MessageData } from './message-data.js'
import type { MessageStore } from './message-store.js'
import type { Projection } from './projection.js'
import { commandStream, snapshotStream, streamName } from './stream-name.js'
import { schemaVersionOf } from './message-data.js'

export const SNAPSHOT_TYPE = 'ledger.snapshot'

/** An entity as the store read it. */
export interface Fetched<D> {
  entity: D
  /** The version of the entity stream. Null when the stream has no messages. */
  version: number | null
  /** The position of the last handled command in the command stream (check 2). -1: none. */
  commandPosition: number
  snapshotUsed: boolean
  snapshotVersion: number | null
}

interface State<D> {
  entity: D
  version: number | null
  commandPosition: number
  snapshotVersion: number | null
  snapshotUsed: boolean
  lastId: string | null
}

/**
 * Reads entities. It starts from its cache, or from the last snapshot, and applies the events
 * after it. It writes a snapshot after the interval of the entity type.
 *
 * A cached entity is used only when the stream still has its last message, at its version. A
 * transaction that rolled back, or a store that was cleared, makes the entry stale.
 */
export class EntityStore<D> {
  // skillsaw-exempt CQ-PARAM: The public options of an entity store
  constructor(
    readonly messageStore: MessageStore,
    readonly projection: Projection<D>,
    readonly category: string,
    readonly cache: Cache = new Cache(),
    readonly snapshots = true,
    readonly batchSize = 1000,
  ) {}

  get entityType(): EntityType<D> {
    return this.projection.entity
  }

  streamName(id: string): string {
    return streamName(this.category, id)
  }

  async fetch(
    id: string,
    options: { useCache?: boolean; snapshots?: boolean; schemaVersion?: number } = {},
  ): Promise<Fetched<D>> {
    const useCache = options.useCache ?? true
    const snapshots = options.snapshots ?? this.snapshots
    const schemaVersion = options.schemaVersion ?? this.entityType.schemaVersion
    const state = (useCache ? await this.fromCache(id) : null) ?? (await this.fromStore(id, snapshots, schemaVersion))

    if (snapshots && schemaVersion === this.entityType.schemaVersion) await this.snapshotWhenDue(id, state)
    if (useCache) this.toCache(id, state)
    return {
      entity: state.entity,
      version: state.version,
      commandPosition: state.commandPosition,
      snapshotUsed: state.snapshotUsed,
      snapshotVersion: state.snapshotVersion,
    }
  }

  /**
   * The entity after each message of the stream, with no cache and no snapshot: a list of
   * [message, entity] pairs. The entity is in its stored form. The inspector uses it.
   */
  async replay(id: string): Promise<[MessageData, Record<string, unknown>][]> {
    const state: State<D> = {
      entity: this.entityType.create(),
      version: null,
      commandPosition: -1,
      snapshotVersion: null,
      snapshotUsed: false,
      lastId: null,
    }
    const pairs: [MessageData, Record<string, unknown>][] = []
    for (;;) {
      const position = state.version === null ? 0 : state.version + 1
      const batch = await this.messageStore.readStream(this.streamName(id), { position, batchSize: this.batchSize })
      for (const message of batch) {
        this.applyMessages(id, state, [message])
        // The stored form has the value of a json field itself: the next message can change it.
        pairs.push([message, structuredClone(this.entityType.shape.dump(state.entity))])
      }
      if (batch.length < this.batchSize) return pairs
    }
  }

  private toCache(id: string, state: State<D>): void {
    const { entity, version, snapshotVersion, commandPosition, lastId } = state
    if (version === null || lastId === null) return
    this.cache.put(this.streamName(id), { entity, version, snapshotVersion, commandPosition, lastId })
  }

  /** The state from the cache, or null. An entry that is stale goes out of the cache. */
  private async fromCache(id: string): Promise<State<D> | null> {
    const stream = this.streamName(id)
    const entry = this.cache.get<D>(stream)
    if (!entry) return null
    const state = await this.fromEntry(id, entry)
    if (!state) this.cache.delete(stream)
    return state
  }

  private async fromEntry(id: string, entry: CacheEntry<D>): Promise<State<D> | null> {
    const batch = await this.messageStore.readStream(this.streamName(id), { position: entry.version, batchSize: this.batchSize })
    if (batch[0]?.id !== entry.lastId) return null
    const state: State<D> = { ...entry, snapshotUsed: false }
    this.applyMessages(id, state, batch.slice(1))
    if (batch.length === this.batchSize) await this.applyStream(id, state)
    return state
  }

  private async fromStore(id: string, snapshots: boolean, schemaVersion: number): Promise<State<D>> {
    const state: State<D> = {
      entity: this.entityType.create(),
      version: null,
      commandPosition: -1,
      snapshotVersion: null,
      snapshotUsed: false,
      lastId: null,
    }
    const snapshot = snapshots ? await this.readSnapshot(id, schemaVersion) : null
    if (snapshot) {
      state.entity = snapshot.entity
      state.version = snapshot.version
      state.commandPosition = snapshot.commandPosition
      state.snapshotVersion = snapshot.version
      state.snapshotUsed = true
    }
    await this.applyStream(id, state)
    // After a snapshot with no newer events, the last message is the one at the snapshot version.
    if (state.snapshotUsed && state.lastId === null && state.version !== null) {
      const [last] = await this.messageStore.readStream(this.streamName(id), { position: state.version, batchSize: 1 })
      state.lastId = last?.id ?? null
    }
    return state
  }

  private async applyStream(id: string, state: State<D>): Promise<void> {
    for (;;) {
      const position = state.version === null ? 0 : state.version + 1
      const batch = await this.messageStore.readStream(this.streamName(id), { position, batchSize: this.batchSize })
      this.applyMessages(id, state, batch)
      if (batch.length < this.batchSize) return
    }
  }

  private applyMessages(id: string, state: State<D>, messages: MessageData[]): void {
    const commands = commandStream(this.category, id)
    for (const message of messages) {
      this.projection.call(state.entity, message)
      const metadata = message.metadata
      if (metadata['causationMessageStreamName'] === commands) {
        const position = Number(metadata['causationMessagePosition'])
        if (Number.isInteger(position) && position > state.commandPosition) state.commandPosition = position
      }
      state.version = message.position
      state.lastId = message.id
    }
  }

  private snapshotDue(state: State<D>): boolean {
    const interval = this.entityType.snapshotEvery
    return interval !== null && state.version !== null && state.version - (state.snapshotVersion ?? -1) >= interval
  }

  private async readSnapshot(id: string, schemaVersion: number) {
    const message = await this.messageStore.lastMessage(snapshotStream(this.category, id))
    if (!message || message.type !== SNAPSHOT_TYPE || schemaVersionOf(message) !== schemaVersion) return null
    return {
      entity: this.entityType.shape.load(message.data['entity'] as Record<string, unknown>),
      version: Number(message.data['version']),
      commandPosition: Number(message.data['commandPosition']),
    }
  }

  private async snapshotWhenDue(id: string, state: State<D>): Promise<void> {
    if (!this.snapshotDue(state)) return
    await this.writeSnapshot(id, state)
    state.snapshotVersion = state.version
  }

  private async writeSnapshot(id: string, state: State<D>): Promise<void> {
    try {
      await this.messageStore.write(
        [
          {
            type: SNAPSHOT_TYPE,
            data: { entity: this.entityType.shape.dump(state.entity), version: state.version, commandPosition: state.commandPosition },
            metadata: { schemaVersion: this.entityType.schemaVersion },
          },
        ],
        snapshotStream(this.category, id),
      )
    } catch (error) {
      console.warn(`[ledger] the snapshot of ${this.streamName(id)} was not written: ${(error as Error).message}`)
    }
  }
}
