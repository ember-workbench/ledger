import type { ContractField } from './fields.js'

export type PresenterPolicy = (user: unknown, id: string) => boolean | Promise<boolean>

/**
 * A presenter gives the client some fields of an entity. The client does not get the entity, so
 * the entity can change with no change to the client. `allowed` is the policy of the HTTP route
 * and of the entity topic. A presenter with no policy is not served over HTTP.
 */
export interface Presenter<D = any> {
  readonly name: string
  readonly category: string
  readonly fields: Record<string, string>
  readonly allowed: PresenterPolicy | null
  present(entity: D, at: Date): Record<string, unknown>
  contractFields(): ContractField[]
}

export function presenter<D>(options: {
  name: string
  category: string
  fields?: Record<string, string>
  allowed?: PresenterPolicy
  present: (entity: D, at: Date) => Record<string, unknown>
}): Presenter<D> {
  const fields = options.fields ?? {}
  return {
    name: options.name,
    category: options.category,
    fields,
    allowed: options.allowed ?? null,
    present: options.present,
    contractFields: () => Object.entries(fields).map(([name, type]) => ({ name, type })),
  }
}
