import type { EntityType } from './entity.js'
import type { MessageData } from './message-data.js'
import type { EventType, Message } from './message.js'

type Applier<D, E> = (entity: D, event: Message<E>) => void

/**
 * Applies events to an entity. One `apply` function for each event type. An event of a type
 * with no function does not change the entity.
 *
 *   const accountProjection = projection(Account)
 *     .apply(Deposited, (account, deposited) => { account.balance += deposited.data.amount })
 */
export class Projection<D> {
  readonly appliers = new Map<string, [EventType<any>, Applier<D, any>]>()

  constructor(readonly entity: EntityType<D>) {}

  apply<E>(eventType: EventType<E>, applier: Applier<D, E>): this {
    this.appliers.set(eventType.type, [eventType, applier])
    return this
  }

  get eventTypes(): EventType<any>[] {
    return [...this.appliers.values()].map(([eventType]) => eventType)
  }

  /** Applies one message of the stored form. Gives true when a function ran. */
  call(entity: D, message: MessageData): boolean {
    const entry = this.appliers.get(message.type)
    if (!entry) return false
    const [eventType, applier] = entry
    applier(entity, eventType.build(message))
    return true
  }
}

export const projection = <D>(entityType: EntityType<D>): Projection<D> => new Projection(entityType)
