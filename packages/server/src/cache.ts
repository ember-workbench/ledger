/** A cached entity, with its version, its snapshot version and the ID of its last message. */
export interface CacheEntry<D> {
  entity: D
  version: number
  snapshotVersion: number | null
  commandPosition: number
  lastId: string
}

/**
 * The entities that a process has read, by stream name. It keeps a copy, and gives a copy, so a
 * handler cannot change a cached entity. The oldest entries go first when it is full.
 */
export class Cache {
  readonly #entries = new Map<string, CacheEntry<unknown>>()

  constructor(readonly limit = 10_000) {}

  get<D>(stream: string): CacheEntry<D> | null {
    const entry = this.#entries.get(stream)
    if (!entry) return null
    this.#entries.delete(stream)
    this.#entries.set(stream, entry)
    return { ...entry, entity: structuredClone(entry.entity) } as CacheEntry<D>
  }

  put<D>(stream: string, entry: CacheEntry<D>): void {
    this.#entries.delete(stream)
    this.#entries.set(stream, { ...entry, entity: structuredClone(entry.entity) })
    while (this.#entries.size > this.limit) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
  }

  delete(stream: string): void {
    this.#entries.delete(stream)
  }

  clear(): void {
    this.#entries.clear()
  }
}
