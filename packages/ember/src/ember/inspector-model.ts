import { trackedObject } from '@ember/reactive/collections'
import type { LedgerClient } from '../client/client.js'
import type { InspectedEntity, InspectedMessage, InspectedStream } from '../client/types.js'

/** One row of the message list of the inspector. */
export interface InspectorRow {
  index: number
  position: string
  type: string
  selected: boolean
}

/** A change of one field of the entity, from the message before to the selected message. */
export interface InspectorChange {
  key: string
  before: string
  after: string
}

interface State {
  stream: string | null
  document: InspectedStream | null
  index: number
  status: 'idle' | 'loading' | 'loaded' | 'error'
  error: unknown
}

const show = (value: unknown): string => (value === undefined ? '' : JSON.stringify(value))

/**
 * The state of `<LedgerInspector>`: one stream, its messages, and the entity after the selected
 * message. The state is tracked.
 *
 *   const model = new InspectorModel(() => ledger.client)
 *   await model.select('points-a1')
 *   model.choose(0)          // the entity after the first message
 */
export class InspectorModel {
  readonly #client: () => LedgerClient
  readonly #limit: number
  readonly #state = trackedObject<State>({ stream: null, document: null, index: -1, status: 'idle', error: null })
  #request = 0

  constructor(client: () => LedgerClient, options: { limit?: number } = {}) {
    this.#client = client
    this.#limit = options.limit ?? 1000
  }

  get stream(): string | null {
    return this.#state.stream
  }

  get status(): State['status'] {
    return this.#state.status
  }

  get error(): unknown {
    return this.#state.error
  }

  get document(): InspectedStream | null {
    return this.#state.document
  }

  /** Reads a stream. The last message is selected. */
  select = async (stream: string): Promise<void> => {
    const request = ++this.#request
    this.#state.stream = stream
    this.#state.status = 'loading'
    this.#state.error = null
    try {
      const document = await this.#client().inspectStream(stream, { limit: this.#limit })
      if (request !== this.#request) return
      this.#state.document = document
      this.#state.index = document.messages.length - 1
      this.#state.status = 'loaded'
    } catch (error) {
      if (request !== this.#request) return
      this.#state.document = null
      this.#state.index = -1
      this.#state.error = error
      this.#state.status = 'error'
    }
  }

  /** Reads the selected stream again. */
  reload = (): Promise<void> => (this.#state.stream ? this.select(this.#state.stream) : Promise.resolve())

  choose = (index: number): void => {
    const count = this.#state.document?.messages.length ?? 0
    if (count === 0) return
    this.#state.index = Math.min(Math.max(index, 0), count - 1)
  }

  previous = (): void => this.choose(this.#state.index - 1)

  next = (): void => this.choose(this.#state.index + 1)

  get rows(): InspectorRow[] {
    const index = this.#state.index
    return (this.#state.document?.messages ?? []).map((message, row) => ({
      index: row,
      position: message.position,
      type: message.type,
      selected: row === index,
    }))
  }

  get selected(): InspectedMessage | null {
    return this.#state.document?.messages[this.#state.index] ?? null
  }

  /** The entity after the selected message, or null for a stream that is not of an entity. */
  get entity(): Record<string, unknown> | null {
    return this.#entityAt(this.#state.index)?.entity ?? null
  }

  /** The fields of the entity that the selected message changed. */
  get changes(): InspectorChange[] {
    const after = this.#entityAt(this.#state.index)?.entity
    if (!after) return []
    const before = this.#entityAt(this.#state.index - 1)?.entity ?? {}
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    return keys
      .filter((key) => show(before[key]) !== show(after[key]))
      .map((key) => ({ key, before: show(before[key]), after: show(after[key]) }))
  }

  get dataJson(): string {
    const selected = this.selected
    return selected ? JSON.stringify(selected.data, null, 2) : ''
  }

  get metadataJson(): string {
    const selected = this.selected
    return selected ? JSON.stringify(selected.metadata, null, 2) : ''
  }

  get entityJson(): string {
    const entity = this.entity
    return entity ? JSON.stringify(entity, null, 2) : ''
  }

  /** The entity row of the message at an index. The replay has one row for each message. */
  #entityAt(index: number): InspectedEntity | null {
    const document = this.#state.document
    const message = document?.messages[index]
    if (!document?.entities || !message) return null
    return document.entities.find((row) => row.position === message.position) ?? null
  }
}
