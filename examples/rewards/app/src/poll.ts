// Reads a value again and again while its owner lives: the rows of a view, the clock. A view of
// the demo is a read model, not an entity: it has no topic, so the page reads it each second.
import { registerDestructor } from '@ember/destroyable'
import { trackedObject } from '@ember/reactive/collections'

export class Poll<T> {
  readonly #state = trackedObject<{ value: T | null; error: string | null; loaded: boolean }>({ value: null, error: null, loaded: false })
  readonly #read: () => Promise<T>
  #reading: Promise<void> | null = null
  #live = true

  constructor(parent: object, read: () => Promise<T>, everyMs = 1000) {
    this.#read = read
    // The first read starts after the render that made the poll.
    queueMicrotask(() => void this.reload())
    const timer = setInterval(() => void this.reload(), everyMs)
    registerDestructor(parent, () => {
      this.#live = false
      clearInterval(timer)
    })
  }

  get value(): T | null {
    return this.#state.value
  }

  get error(): string | null {
    return this.#state.error
  }

  get loaded(): boolean {
    return this.#state.loaded
  }

  reload(): Promise<void> {
    if (!this.#live) return Promise.resolve()
    this.#reading ??= this.#read()
      .then(
        (value) => {
          if (!this.#live) return
          if (JSON.stringify(value) !== JSON.stringify(this.#state.value)) this.#state.value = value
          if (this.#state.error !== null) this.#state.error = null
          if (!this.#state.loaded) this.#state.loaded = true
        },
        (error: unknown) => {
          if (!this.#live) return
          this.#state.error = error instanceof Error ? error.message : String(error)
          this.#state.loaded = true
        },
      )
      .finally(() => {
        this.#reading = null
      })
    return this.#reading
  }
}
