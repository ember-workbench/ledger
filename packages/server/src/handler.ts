import { ConfigurationError } from './errors.js'
import type { CommandType, EventType, Message } from './message.js'
import type { Projection } from './projection.js'
import { parseTime } from './time.js'

export type CommandStatus = 'accepted' | 'rejected'

/** What a handler function gets: it adds events with `write`, or rejects with `reject`. */
export class HandlerContext {
  readonly events: Message<any>[] = []
  rejection: string | null = null
  readonly #command: Message<any> | undefined

  constructor(command?: Message<any>) {
    this.#command = command
  }

  /**
   * The time of the command: its `commandTime` metadata, else the time the store wrote it, else
   * now. Decide with this time, not with the wall clock.
   */
  get time(): Date {
    const value = this.#command?.metadata['commandTime']
    if (typeof value === 'string') return parseTime(value)
    return this.#command?.time ?? new Date()
  }

  write<E>(event: Message<E>): Message<E> {
    this.events.push(event)
    return event
  }

  /** Adds a rejection event that follows the command, with a reason. */
  reject<E>(eventType: EventType<E>, command: Message<any>, values: { reason: string } & Partial<E>): Message<E> {
    this.rejection = values.reason
    return this.write(eventType.follow(command, values as Partial<E>))
  }
}

type HandleFunction<C, D> = (command: Message<C>, entity: D, context: HandlerContext) => void | Promise<void>

export interface HandlerOutcome {
  events: Message<any>[]
  status: CommandStatus
  reason: string | null
}

/**
 * Handles the commands of one category. One function for each command type. The runtime writes
 * the events after the function, with the expected version of the entity stream.
 *
 *   const accountHandler = handler({ category: 'account', projection: accountProjection })
 *     .handle(Withdraw, (command, account, h) => {
 *       if (account.balance < command.data.amount)
 *         return void h.reject(WithdrawalRejected, command, { reason: 'insufficient_funds' })
 *       h.write(Withdrawn.follow(command))
 *     })
 */
export class Handler<D> {
  readonly handlers = new Map<string, [CommandType<any>, HandleFunction<any, D>]>()

  constructor(
    readonly category: string,
    readonly projection: Projection<D>,
  ) {
    if (!category) throw new ConfigurationError('A handler needs a category')
  }

  handle<C>(commandType: CommandType<C>, fn: HandleFunction<C, D>): this {
    if (!commandType.category) commandType.category = this.category
    this.handlers.set(commandType.type, [commandType, fn])
    return this
  }

  get commandTypes(): CommandType<any>[] {
    return [...this.handlers.values()].map(([commandType]) => commandType)
  }

  async call(command: Message<any>, entity: D): Promise<HandlerOutcome> {
    const entry = this.handlers.get(command.type)
    if (!entry) throw new ConfigurationError(`No function handles ${command.type}`)
    const context = new HandlerContext(command)
    await entry[1](command, entity, context)
    return { events: context.events, status: context.rejection === null ? 'accepted' : 'rejected', reason: context.rejection }
  }
}

export const handler = <D>(options: { category: string; projection: Projection<D> }): Handler<D> =>
  new Handler(options.category, options.projection)
