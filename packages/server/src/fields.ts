import { ConfigurationError } from './errors.js'
import { parseTime } from './time.js'

export type FieldKind = 'string' | 'integer' | 'number' | 'boolean' | 'time' | 'date' | 'json' | 'object' | 'array'
export type JsonSchema = Record<string, unknown>

/** A typed field of a message or an entity. `T` is the type in code. */
export interface Field<T> {
  readonly kind: FieldKind
  readonly required: boolean
  readonly enum?: readonly string[]
  /** The name of the type of a list item or of a nested object, for the contract. */
  readonly of?: string
  defaultValue(): T
  load(value: unknown): T
  dump(value: T): unknown
  schema(): JsonSchema
  /** Only for type inference. */
  readonly __type?: T
}

export type Fields = Record<string, Field<any>>
export type DataOf<F extends Fields> = { [K in keyof F]: F[K] extends Field<infer T> ? T : never }

interface BaseOptions {
  enum?: readonly string[]
}

interface Factory<T> {
  (options: BaseOptions & ({ required: true } | { default: T | (() => T) })): Field<T>
  (options?: BaseOptions & { required?: false }): Field<T | null>
}

function factory<T>(
  kind: FieldKind,
  base: JsonSchema,
  load: (value: unknown) => T,
  dump: (value: T) => unknown,
): Factory<T> {
  return ((options: BaseOptions & { required?: boolean; default?: T | (() => T) } = {}) => {
    const schema = options.enum ? { ...base, enum: [...options.enum] } : base
    return {
      kind,
      required: options.required === true,
      ...(options.enum ? { enum: options.enum } : {}),
      defaultValue: () => {
        const value = typeof options.default === 'function' ? (options.default as () => T)() : options.default
        return (value === undefined ? null : structuredClone(value)) as T
      },
      load: (value: unknown) => (value === null || value === undefined ? (null as T) : load(value)),
      dump: (value: T) => (value === null || value === undefined ? null : dump(value)),
      schema: () => schema,
    } satisfies Field<T>
  }) as Factory<T>
}

const toInteger = (value: unknown): number => {
  // Number('') is 0.
  const number = typeof value === 'string' ? (value.trim() === '' ? NaN : Number(value)) : (value as number)
  if (!Number.isInteger(number)) throw new TypeError(`${String(value)} is not an integer`)
  return number
}

/** The field types. A field with no `required` and no `default` can be null. */
export const field = {
  string: factory<string>('string', { type: 'string' }, (value) => String(value), (value) => value),
  integer: factory<number>('integer', { type: 'integer' }, toInteger, toInteger),
  number: factory<number>('number', { type: 'number' }, (value) => Number(value), (value) => value),
  boolean: factory<boolean>('boolean', { type: 'boolean' }, (value) => value === true, (value) => value),
  /** A time. The stored form is an ISO 8601 string in UTC. */
  time: factory<Date>(
    'time',
    { type: 'string', format: 'date-time' },
    (value) => (value instanceof Date ? value : parseTime(String(value))),
    (value) => value.toISOString(),
  ),
  /** A date with no time, as `YYYY-MM-DD`. */
  date: factory<string>('date', { type: 'string', format: 'date' }, (value) => String(value), (value) => value),
  json: <T = unknown>() => factory<T>('json', {}, (value) => value as T, (value) => value)(),

  /** A nested value with its own fields. */
  object<F extends Fields>(name: string, fields: F) {
    const shape = shapeOf(fields)
    return factory<DataOf<F>>(
      'object',
      { ...shape.schema(), title: name },
      (value) => shape.load(value as Record<string, unknown>),
      (value) => shape.dump(value),
    )
  },

  /** A list of one field type. */
  array<T>(of: Field<T>, name?: string): Field<NonNullable<T>[]> {
    const item = of
    return {
      kind: 'array',
      required: false,
      of: name ?? item.kind,
      defaultValue: () => [],
      load: (value) => (Array.isArray(value) ? value.map((entry) => item.load(entry) as NonNullable<T>) : []),
      dump: (value) => (value ?? []).map((entry) => item.dump(entry)),
      schema: () => ({ type: 'array', items: item.schema() }),
    }
  },
}

/** The functions of one set of fields. */
export interface Shape<D> {
  readonly fields: Fields
  create(values?: Partial<D>): D
  /** Builds the value from the stored form. Keys that no field has are ignored. */
  load(data: Record<string, unknown> | null | undefined): D
  /** The stored form. */
  dump(value: D): Record<string, unknown>
  schema(): JsonSchema
  contractFields(): ContractField[]
}

export interface ContractField {
  name: string
  type: string
  of?: string
  required?: true
  enum?: string[]
}

export function shapeOf<F extends Fields>(fields: F): Shape<DataOf<F>> {
  for (const [name, spec] of Object.entries(fields)) {
    if (!spec || typeof spec.load !== 'function') throw new ConfigurationError(`The field ${name} is not a field`)
  }
  const entries = Object.entries(fields)
  return {
    fields,
    create(values = {}) {
      const value: Record<string, unknown> = {}
      for (const [name, spec] of entries) value[name] = name in values ? (values as Record<string, unknown>)[name] : spec.defaultValue()
      return value as DataOf<F>
    },
    load(data) {
      const value: Record<string, unknown> = {}
      for (const [name, spec] of entries) {
        value[name] = data && name in data ? spec.load(data[name]) : spec.defaultValue()
      }
      return value as DataOf<F>
    },
    dump(value) {
      const data: Record<string, unknown> = {}
      for (const [name, spec] of entries) data[name] = spec.dump((value as Record<string, unknown>)[name])
      return data
    },
    schema() {
      return {
        type: 'object',
        properties: Object.fromEntries(entries.map(([name, spec]) => [name, spec.schema()])),
        required: entries.filter(([, spec]) => spec.required).map(([name]) => name),
      }
    },
    contractFields() {
      return entries.map(([name, spec]) => {
        const entry: ContractField = { name, type: spec.kind }
        if (spec.of) entry.of = spec.of
        if (spec.kind === 'object') entry.of = String(spec.schema()['title'] ?? 'object')
        if (spec.required) entry.required = true
        if (spec.enum) entry.enum = [...spec.enum]
        return entry
      })
    },
  }
}
