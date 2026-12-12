import { type DataOf, type Fields, type Shape, shapeOf } from './fields.js'

/**
 * The state of one stream. A projection builds it, and the store saves it as a snapshot. It has
 * the role that DDD calls an aggregate. The state is a plain object with typed fields.
 */
export interface EntityType<D> {
  readonly name: string
  readonly shape: Shape<D>
  readonly schemaVersion: number
  /** Write a snapshot after this count of events. Null: no snapshots. */
  readonly snapshotEvery: number | null
  create(): D
}

/** The state type of an entity: `EntityState<typeof Account>`. */
export type EntityState<E> = E extends EntityType<infer D> ? D : never

export interface EntityOptions {
  schemaVersion?: number
  snapshotEvery?: number
}

export function entity<F extends Fields>(name: string, fields: F, options: EntityOptions = {}): EntityType<DataOf<F>> {
  const shape = shapeOf(fields)
  return {
    name,
    shape,
    schemaVersion: options.schemaVersion ?? 1,
    snapshotEvery: options.snapshotEvery ?? null,
    create: () => shape.create(),
  }
}
