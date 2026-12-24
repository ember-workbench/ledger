import { randomUUID } from 'node:crypto'
import { ConfigurationError } from './errors.js'
import { type DataOf, type Fields, type JsonSchema, type Shape, shapeOf } from './fields.js'
import { type JsonObject, type MessageData, type NewMessage, schemaVersionOf } from './message-data.js'
import { parseTime } from './time.js'

/** A message in code: its data, its metadata, and after a read, the fields of its stored form. */
export interface Message<D> {
  readonly type: string
  /** The type of the message, for its stored form. */
  readonly messageType: MessageType<D>
  id: string | null
  data: D
  metadata: JsonObject
  streamName: string | null
  position: number | null
  globalPosition: number | null
  time: Date | null
}

export type Upcaster = (data: Record<string, unknown>) => Record<string, unknown>

export interface MessageType<D> {
  readonly kind: 'event' | 'command'
  /** The explicit type name. Class names differ between languages, so each message declares it. */
  readonly type: string
  readonly schemaVersion: number
  readonly shape: Shape<D>
  /** A new message. Missing fields get their defaults. */
  create(data?: Partial<D>, metadata?: JsonObject): Message<D>
  /** Builds a message from its stored form, with the upcasters of the older schema versions. */
  build(message: MessageData): Message<D>
  /**
   * A new message that follows another (Eventide's `follow`): it copies the fields that have the
   * same name, and the causation, correlation, reply and user metadata.
   */
  follow(preceding: Message<any>, values?: Partial<D>): Message<D>
  jsonSchema(): JsonSchema
}

export type EventType<D> = MessageType<D> & { readonly kind: 'event' }

export interface Reservation {
  /** The category of the reservation stream, for example `depositReference`. */
  category: string
  /** The field that has the business key. */
  field: string
  rejection: EventType<any>
  reason: string
}

export interface Rejection {
  event: EventType<any>
  reasons: string[]
}

export type Policy = (user: unknown, context: Record<string, string>) => boolean | Promise<boolean>

export interface CommandType<D> extends MessageType<D> {
  readonly kind: 'command'
  /** The field that has the ID of the entity. */
  readonly idField: keyof D & string
  /** The category of the entity stream. A handler sets it when the command has none. */
  category: string | null
  readonly mode: 'direct' | 'async'
  readonly reservation: Reservation | null
  readonly rejections: Rejection[]
  /** The Scribe catalog entry. The Scribe ID is the message type. */
  readonly title: string | null
  readonly needs: string[]
  /** The ID of the entity comes from this context key, not from the arguments. */
  readonly entityFrom: string | null
  readonly allowed: Policy | null
  entityId(command: Message<D>): string
  /** The JSON Schema of the Scribe arguments: the data, with no ID field when it comes from the context. */
  argumentsSchema(): JsonSchema
}

export interface EventOptions {
  schemaVersion?: number
  /** Changes the data of a schema version to the next version when a store reads it. */
  upcast?: Record<number, Upcaster>
}

export interface CommandOptions<D> extends EventOptions {
  idField: keyof D & string
  category?: string
  mode?: 'direct' | 'async'
  /** A business key: a second command with the same value of `field` is rejected (check 3). */
  reserve?: { category: string; field: keyof D & string; rejection: EventType<any>; reason?: string }
  /** The rejection events and their reasons, for the contract. */
  rejects?: Rejection[]
  title?: string
  needs?: string[]
  entityFrom?: string
  allowed?: Policy
}

/** A time in the form of `commandTime`: ISO 8601, UTC, with milliseconds. */
export function formatTime(time: Date | string): string {
  return (typeof time === 'string' ? parseTime(time) : time).toISOString()
}

export function followMetadata(preceding: Message<any>): JsonObject {
  const metadata: JsonObject = {
    causationMessageId: preceding.id,
    causationMessageStreamName: preceding.streamName,
    causationMessagePosition: preceding.position,
    causationMessageGlobalPosition: preceding.globalPosition,
  }
  for (const key of ['correlationStreamName', 'replyStreamName', 'userId', 'commandTime']) {
    if (key in preceding.metadata) metadata[key] = preceding.metadata[key]
  }
  return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value !== null && value !== undefined))
}

/** The stored form of a message, ready to write. */
export function toNewMessage<D>(message: Message<D>): Required<NewMessage> {
  const messageType = message.messageType
  const metadata = { ...message.metadata }
  if (messageType.schemaVersion !== 1) metadata['schemaVersion'] = messageType.schemaVersion
  return { id: message.id ?? randomUUID(), type: message.type, data: messageType.shape.dump(message.data), metadata }
}

function messageType<F extends Fields>(
  kind: 'event' | 'command',
  type: string,
  fields: F,
  options: EventOptions,
): MessageType<DataOf<F>> {
  if (!type) throw new ConfigurationError('A message needs a type')
  const shape = shapeOf(fields)
  const schemaVersion = options.schemaVersion ?? 1
  const upcasters = options.upcast ?? {}
  const make = (data: DataOf<F>, metadata: JsonObject): Message<DataOf<F>> => ({
    type,
    messageType: self,
    id: null,
    data,
    metadata,
    streamName: null,
    position: null,
    globalPosition: null,
    time: null,
  })
  const self: MessageType<DataOf<F>> = {
    kind,
    type,
    schemaVersion,
    shape,
    create: (data = {}, metadata = {}) => make(shape.create(data), { ...metadata }),
    build(stored) {
      let data = { ...stored.data }
      for (let version = schemaVersionOf(stored); version < schemaVersion; version += 1) {
        const upcaster = upcasters[version]
        if (upcaster) data = upcaster({ ...data })
      }
      return {
        ...make(shape.load(data), { ...stored.metadata }),
        id: stored.id,
        streamName: stored.streamName,
        position: stored.position,
        globalPosition: stored.globalPosition,
        time: stored.time,
      }
    },
    follow(preceding, values = {}) {
      const copied: Record<string, unknown> = {}
      const source = preceding.data as Record<string, unknown>
      for (const name of Object.keys(fields)) if (source && name in source) copied[name] = source[name]
      return make(shape.create({ ...copied, ...values } as Partial<DataOf<F>>), followMetadata(preceding))
    },
    jsonSchema: () => shape.schema(),
  }
  return self
}

/** Defines an event: a change that occurred. The name is in the past tense. */
export function event<F extends Fields>(type: string, fields: F, options: EventOptions = {}): EventType<DataOf<F>> {
  return messageType('event', type, fields, options) as EventType<DataOf<F>>
}

/** The schema of an object with no field `omitted`. */
function schemaWithout(schema: JsonSchema, omitted: string): JsonSchema {
  const { properties, required } = schema as { properties: Record<string, unknown>; required: string[] }
  const { [omitted]: _omitted, ...others } = properties
  return { ...schema, properties: others, required: required.filter((name) => name !== omitted) }
}

const allNeeds = (needs: string[], entityFrom: string | undefined): string[] => [
  ...new Set([...needs, ...(entityFrom ? [entityFrom] : [])]),
]

const reservationOf = <D>({ category, field, rejection, reason }: NonNullable<CommandOptions<D>['reserve']>): Reservation => ({
  category,
  field,
  rejection,
  reason: reason ?? 'duplicate_reference',
})

/** The rejections of a command, first the one of its reservation: one entry for each event, with each reason one time. */
function rejectionsOf(reservation: Reservation | null, rejects: Rejection[]): Rejection[] {
  const reserved = reservation ? [{ event: reservation.rejection, reasons: [reservation.reason] }] : []
  const merged: Rejection[] = []
  for (const { event, reasons } of [...reserved, ...rejects]) {
    const entry = merged.find((item) => item.event === event)
    if (entry) entry.reasons = [...new Set([...entry.reasons, ...reasons])]
    else merged.push({ event, reasons: [...reasons] })
  }
  return merged
}

/** Defines a command: a request for a change. A handler can reject it. */
export function command<F extends Fields>(
  type: string,
  fields: F,
  options: CommandOptions<DataOf<F>>,
): CommandType<DataOf<F>> {
  const base = messageType('command', type, fields, options)
  if (!(options.idField in fields)) throw new ConfigurationError(`${type}: the ID field ${options.idField} is not a field`)
  const reservation = options.reserve ? reservationOf(options.reserve) : null

  return Object.assign(base, {
    kind: 'command' as const,
    idField: options.idField,
    category: options.category ?? null,
    mode: options.mode ?? 'direct',
    reservation,
    rejections: rejectionsOf(reservation, options.rejects ?? []),
    title: options.title ?? null,
    needs: allNeeds(options.needs ?? [], options.entityFrom),
    entityFrom: options.entityFrom ?? null,
    allowed: options.allowed ?? null,
    entityId(message: Message<DataOf<F>>) {
      const id = (message.data as Record<string, unknown>)[options.idField]
      if (id === null || id === undefined || id === '') throw new ConfigurationError(`${type} has no ${options.idField}`)
      return String(id)
    },
    argumentsSchema: () => (options.entityFrom ? schemaWithout(base.jsonSchema(), options.idField) : base.jsonSchema()),
  }) as CommandType<DataOf<F>>
}
