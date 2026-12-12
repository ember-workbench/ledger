/** A JSON:API document of a topic, as Dovetail sends it. */
export interface TopicDocument {
  data: { type: string; id: string; attributes?: Record<string, unknown> } | null
}

export interface TopicListener {
  /** Called with each document of the topic. */
  document(document: TopicDocument): void
  /**
   * Called after each join of the topic: the first join, and each join after a reconnect. A
   * client can miss documents while it is not joined, so it reads the state again here.
   */
  joined?(): void
}

/** The Ledger topics. `dovetailTopics` reads them from a Dovetail connection. */
export interface Topics {
  /** Joins `room`. Gives a function that leaves it. */
  subscribe(room: string, listener: TopicListener): () => void
}

/** The part of a `Connection` of `@dovetail-ts/core` that the topics use. */
export interface ConnectionLike {
  retain(room: string): () => void
  onJoin(room: string, listener: () => void): () => void
  onFeed(room: string, listener: (message: { ops: ReadonlyArray<{ op: string; document?: unknown }> }) => void): () => void
}

/**
 * The Ledger topics on a Dovetail connection. Each publish of the server is an upsert op. Give
 * a function when the connection comes later, as `() => dovetail.connection` of the Dovetail
 * service: each subscribe reads it. With no connection, a subscriber is told that it joined, so
 * the client reads the state one time, and gets no changes.
 */
export function dovetailTopics(connection: ConnectionLike | (() => ConnectionLike | null | undefined)): Topics {
  return {
    subscribe(room, listener) {
      const current = typeof connection === 'function' ? connection() : connection
      if (!current) {
        let left = false
        queueMicrotask(() => {
          if (!left) listener.joined?.()
        })
        return () => {
          left = true
        }
      }
      const stopFeed = current.onFeed(room, (message) => {
        for (const op of message.ops) {
          if (op.op === 'upsert' && op.document) listener.document(op.document as TopicDocument)
        }
      })
      const stopJoin = current.onJoin(room, () => listener.joined?.())
      const release = current.retain(room)
      return () => {
        stopFeed()
        stopJoin()
        release()
      }
    },
  }
}

/**
 * Topics in memory, for tests. `publish` has the shape of the Dovetail server publish, so a
 * `dovetailPublisher(topics)` of `@ledger-ts/server` can send to it. A subscriber joins in a
 * microtask.
 */
export class MemoryTopics implements Topics {
  readonly #listeners = new Map<string, Set<TopicListener>>()
  readonly published: Array<{ room: string; document: TopicDocument }> = []

  subscribe(room: string, listener: TopicListener): () => void {
    const listeners = this.#listeners.get(room) ?? new Set()
    this.#listeners.set(room, listeners)
    listeners.add(listener)
    queueMicrotask(() => {
      if (listeners.has(listener)) listener.joined?.()
    })
    return () => {
      listeners.delete(listener)
    }
  }

  publish(room: string, document: unknown): void {
    this.published.push({ room, document: document as TopicDocument })
    for (const listener of [...(this.#listeners.get(room) ?? [])]) listener.document(document as TopicDocument)
  }

  /** The count of subscribers of `room`. */
  subscribers(room: string): number {
    return this.#listeners.get(room)?.size ?? 0
  }

  /** Calls `joined` of each subscriber again, as a reconnect does. */
  rejoin(): void {
    for (const listeners of this.#listeners.values()) for (const listener of listeners) listener.joined?.()
  }
}
