// Runs commands for a page and keeps the last outcome, for the result panel. A command can run
// again with the same client ID: the server gives the first result, and applies nothing twice.
import { registerDestructor } from '@ember/destroyable'
import { trackedObject } from '@ember/reactive/collections'
import type { CommandRef, LedgerResult, LedgerService } from '@ledger-ts/ember'

export interface Outcome {
  label: string
  command: string
  clientId: string
  /** accepted, rejected, pending or unfinished. Null when the server answered an error. */
  status: string | null
  reason: string | null
  replayed: boolean
  events: string[]
  /** The error of the request: a policy (403), a need or an argument (422). */
  error: string | null
  ms: number
}

interface LastRun {
  label: string
  command: CommandRef<any, any, any>
  args: unknown
  context: unknown
  clientId: string
}

export class Runner {
  readonly #ledger: LedgerService
  readonly #state = trackedObject<{ busy: boolean; outcome: Outcome | null; last: LastRun | null; runs: number }>({
    busy: false,
    outcome: null,
    last: null,
    runs: 0,
  })
  #live = true

  constructor(parent: object, ledger: LedgerService) {
    this.#ledger = ledger
    registerDestructor(parent, () => {
      this.#live = false
    })
  }

  get busy(): boolean {
    return this.#state.busy
  }

  get outcome(): Outcome | null {
    return this.#state.outcome
  }

  /** The count of the runs that ended. The end-to-end tests wait for it. */
  get runs(): number {
    return this.#state.runs
  }

  get canRepeat(): boolean {
    return this.#state.last !== null && !this.#state.busy
  }

  run<C extends CommandRef<any, any, any>>(
    label: string,
    command: C,
    args: unknown,
    context: unknown,
    clientId?: string,
  ): Promise<LedgerResult | null> {
    return this.#run({ label, command, args, context, clientId: clientId ?? crypto.randomUUID() })
  }

  /** Sends the last command again: with the same client ID, or with a new one. */
  repeat(sameClientId: boolean): Promise<LedgerResult | null> {
    const last = this.#state.last
    if (!last) return Promise.resolve(null)
    return this.#run({ ...last, clientId: sameClientId ? last.clientId : crypto.randomUUID() })
  }

  async #run(run: LastRun): Promise<LedgerResult | null> {
    this.#state.busy = true
    this.#state.last = run
    const started = performance.now()
    const outcome: Outcome = {
      label: run.label,
      command: run.command.type,
      clientId: run.clientId,
      status: null,
      reason: null,
      replayed: false,
      events: [],
      error: null,
      ms: 0,
    }
    let result: LedgerResult | null = null
    try {
      result = await this.#ledger.run(run.command, run.args as any, run.context as any, { clientId: run.clientId })
      outcome.status = result.status
      outcome.reason = result.reason
      outcome.replayed = result.replayed
      outcome.events = result.events.map((event) => event.type)
    } catch (error) {
      const status = (error as { status?: number }).status
      outcome.error = `${status ? `${status}: ` : ''}${error instanceof Error ? error.message : String(error)}`
    }
    outcome.ms = Math.round(performance.now() - started)
    if (this.#live) {
      this.#state.outcome = outcome
      this.#state.busy = false
      this.#state.runs += 1
    }
    return result
  }
}
