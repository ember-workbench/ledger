import { ConfigurationError } from './errors.js'
import type { MessageData } from './message-data.js'
import type { MessageWriter } from './message-store.js'
import type { EventType, Message } from './message.js'
import type { Runtime } from './runtime.js'

export interface ViewContext {
  readonly runtime: Runtime
  /**
   * In an inline view and in a rebuild: the writer of the transaction. `transaction.db` is the
   * transaction of the adapter, for example the Kysely `Transaction`: write the rows with it.
   * Null in an async view.
   */
  readonly transaction: MessageWriter | null
}

type ViewApplier<E> = (event: Message<E>, context: ViewContext) => unknown

export interface ViewOptions {
  /** The name of the view: the name of its consumer, and the key of a rebuild. */
  name: string
  /** The categories of the entity streams that the view reads. */
  reads: string[]
  /** `inline` writes in the transaction of the events. `async` (the default) writes in a consumer of the host. */
  mode?: 'inline' | 'async'
  /** Removes each row. A rebuild calls it first. */
  clear?: (context: ViewContext) => void | Promise<void>
}

/**
 * A view: a table of the app that events change. One `apply` function for each event type.
 *
 *   const balances = view({ name: 'account_balances', reads: ['account'], mode: 'inline', clear })
 *     .apply(Deposited, async (deposited, { transaction }) => {
 *       const db = (transaction?.db ?? appDb) as Kysely<AppTables>
 *       await db.updateTable('balances')
 *         .set((eb) => ({ balance: eb('balance', '+', deposited.data.amount), version: deposited.position }))
 *         .where('account_id', '=', deposited.data.accountId)
 *         .where('version', '<', deposited.position)
 *         .execute()
 *     })
 *
 * A view can get an event two times: after a restart of its consumer, or after a rewind. Keep
 * the position of the last event of each stream in the row, and ignore an event at or before it.
 * An inline view gets the events before the commit: they have no global position (0).
 */
export class View {
  readonly name: string
  readonly reads: string[]
  readonly mode: 'inline' | 'async'
  readonly appliers = new Map<string, [EventType<any>, ViewApplier<any>]>()
  readonly #clear: ViewOptions['clear']

  constructor(options: ViewOptions) {
    if (!options.name) throw new ConfigurationError('A view needs a name')
    this.name = options.name
    this.reads = options.reads
    this.mode = options.mode ?? 'async'
    this.#clear = options.clear
  }

  get inline(): boolean {
    return this.mode === 'inline'
  }

  apply<E>(eventType: EventType<E>, fn: ViewApplier<E>): this {
    this.appliers.set(eventType.type, [eventType, fn])
    return this
  }

  /** Applies one message of the stored form. Gives true when a function ran. */
  async call(message: MessageData, context: ViewContext): Promise<boolean> {
    const entry = this.appliers.get(message.type)
    if (!entry) return false
    const [eventType, fn] = entry
    await fn(eventType.build(message), context)
    return true
  }

  async clear(context: ViewContext): Promise<void> {
    if (!this.#clear) throw new ConfigurationError(`The view ${this.name} has no clear function, so it cannot be rebuilt`)
    await this.#clear(context)
  }
}

export const view = (options: ViewOptions): View => new View(options)
