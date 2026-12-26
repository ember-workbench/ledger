import Service from '@ember/service'
import { trackedObject } from '@ember/reactive/collections'
import { waitForPromise } from '@ember/test-waiters'
import { createCommandsClient } from '@scribe-ts/commands-client'
import { type CommandsLike, LedgerClient, type LedgerClientOptions, type RunOptions } from '../client/client.js'
import type { ArgsOf, CommandRef, ContextOf, DataOf, LedgerResult, PresenterRef, PresenterValue, ReasonOf } from '../client/types.js'

export interface LedgerServiceConfig extends Omit<LedgerClientOptions, 'commands' | 'track'> {
  /** The Scribe commands client. The default is a new one on `scribeUrl`. */
  commands?: CommandsLike
  /** The mount path of Scribe, when the service makes the commands client. It sends the `headers` too. */
  scribeUrl?: string
}

/**
 * The Ledger service. Configure it one time, for example in an instance initializer:
 *
 *   owner.lookup('service:ledger').configure({ baseUrl: '/ledger', scribeUrl: '/scribe', topics })
 *
 * Each request and each wait of the service is a test waiter, so `await settled()` waits for it.
 */
export default class LedgerService extends Service {
  #client: LedgerClient | null = null
  #stopWatching: (() => void) | null = null
  readonly #page = trackedObject<{ streams: string[] }>({ streams: [] })

  configure(config: LedgerServiceConfig): LedgerClient {
    const { commands, scribeUrl, ...options } = config
    this.#stopWatching?.()
    this.#client = new LedgerClient({
      ...options,
      commands:
        commands ??
        createCommandsClient({
          baseUrl: scribeUrl ?? '/scribe',
          ...(options.fetch ? { fetch: options.fetch } : {}),
          ...(options.headers ? { headers: options.headers } : {}),
        }),
      track: (promise) => waitForPromise(promise),
    })
    this.#page.streams = []
    // A watch starts during a render. The tracked list changes after the render, in a microtask.
    let queued = false
    const client = this.#client
    this.#stopWatching = client.onWatchedStreams(() => {
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (this.#client === client) this.#page.streams = client.watchedStreams
      })
    })
    return this.#client
  }

  /** The streams of the entities that the page watches. Tracked: `<LedgerInspector>` shows them. */
  get streamsOnPage(): string[] {
    return this.#page.streams
  }

  get client(): LedgerClient {
    if (!this.#client) throw new Error('The ledger service has no configuration. Call configure() first.')
    return this.#client
  }

  get isConfigured(): boolean {
    return this.#client !== null
  }

  /** Runs a command. See `LedgerClient.run`. */
  run<C extends CommandRef<any, any, any>>(
    command: C,
    args: ArgsOf<C>,
    context?: ContextOf<C>,
    options?: RunOptions,
  ): Promise<LedgerResult<ReasonOf<C>>> {
    return this.client.run(command, args, context, options)
  }

  result(commandId: string): Promise<LedgerResult> {
    return this.client.result(commandId)
  }

  wait(result: LedgerResult, options?: { waitMs?: number; signal?: AbortSignal }): Promise<LedgerResult> {
    return this.client.wait(result, options)
  }

  present<P extends PresenterRef<any>>(presenter: P, id: string): Promise<PresenterValue<DataOf<P>>> {
    return this.client.present(presenter, id)
  }
}

export { LedgerService }
