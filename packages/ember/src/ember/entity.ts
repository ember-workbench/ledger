import { registerDestructor } from '@ember/destroyable'
import { getOwner } from '@ember/owner'
import { trackedObject } from '@ember/reactive/collections'
import type { EntityState, EntityWatch, LedgerClient } from '../client/client.js'
import type { DataOf, PresenterRef, PresenterValue } from '../client/types.js'
import type LedgerService from './service.js'

/** The value of a presenter for one entity. It changes with each change of the entity. */
export interface EntityResource<D> {
  /** The data of the presenter, or null before the first read. */
  readonly value: D | null
  /** The version of the entity stream, as a string. */
  readonly version: string | null
  readonly isLoading: boolean
  /** The error of the last read, or null. */
  readonly error: unknown
  /** The whole answer of the presenter route. */
  readonly current: PresenterValue<D> | null
  /** Reads the presenter again. */
  refresh(): Promise<void>
}

export interface EntityOptions {
  /** The service or the client. The default is the `ledger` service of the owner of `parent`. */
  ledger?: LedgerService | LedgerClient
}

class EntityValue<D> implements EntityResource<D> {
  readonly #parent: object
  readonly #presenter: PresenterRef<D>
  readonly #id: () => string | null | undefined
  readonly #ledger: LedgerService | LedgerClient | undefined
  #destroyed = false
  #current: { id: string; state: EntityState<D>; watch: EntityWatch<D> } | null = null

  constructor(parent: object, presenter: PresenterRef<D>, id: () => string | null | undefined, options: EntityOptions) {
    this.#parent = parent
    this.#presenter = presenter
    this.#id = id
    this.#ledger = options.ledger
    registerDestructor(parent, () => {
      this.#destroyed = true
      this.#stop()
    })
  }

  #client(): LedgerClient {
    const ledger = this.#ledger ?? (getOwner(this.#parent)?.lookup('service:ledger') as LedgerService | undefined)
    if (!ledger) throw new Error('entity() needs the ledger service, or a ledger option')
    return 'client' in ledger ? ledger.client : ledger
  }

  /**
   * The state of the current ID. The ID is read here, so a change of an argument starts a new
   * watch. The watch writes to the tracked state only after a read, never during a render. After
   * the parent is destroyed, nothing stops a new watch, so there is no state.
   */
  #state(): EntityState<D> | null {
    if (this.#destroyed) return null
    const id = this.#id()
    if (id == null || id === '') {
      this.#stop()
      return null
    }
    if (this.#current?.id === id) return this.#current.state
    this.#stop()
    const state = trackedObject<EntityState<D>>({ status: 'loading', value: null, error: null })
    const watch = this.#client().watch(this.#presenter, id, (next) => {
      state.status = next.status
      state.value = next.value as PresenterValue<D> | null
      state.error = next.error
    })
    this.#current = { id, state, watch }
    return state
  }

  #stop(): void {
    this.#current?.watch.stop()
    this.#current = null
  }

  get current(): PresenterValue<D> | null {
    return this.#state()?.value ?? null
  }

  get value(): D | null {
    return this.current?.data ?? null
  }

  get version(): string | null {
    return this.current?.version ?? null
  }

  get isLoading(): boolean {
    return this.#state()?.status === 'loading'
  }

  get error(): unknown {
    return this.#state()?.error ?? null
  }

  refresh(): Promise<void> {
    this.#state()
    return this.#current?.watch.refresh() ?? Promise.resolve()
  }
}

/**
 * The value of a presenter, for a component or any object with an owner. It reads the
 * presenter, joins the entity topic, and reads again after each change. It stops when `parent`
 * is destroyed.
 *
 *   wallet = entity(this, Wallet, () => this.args.accountId)
 */
export function entity<P extends PresenterRef<any>>(
  parent: object,
  presenter: P,
  id: () => string | null | undefined,
  options: EntityOptions = {},
): EntityResource<DataOf<P>> {
  return new EntityValue(parent, presenter, id, options)
}
