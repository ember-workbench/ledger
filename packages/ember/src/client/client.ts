import type { Topics } from './topics.js'
import {
  type ArgsOf,
  type CommandRef,
  type ContextOf,
  commandTopic,
  type DataOf,
  type InspectedCategory,
  type InspectedStream,
  entityTopic,
  type LedgerEvent,
  type LedgerResult,
  type PresenterRef,
  type PresenterValue,
  type ReasonOf,
  type RequestFetch,
  type ResultStatus,
  streamNameOf,
} from './types.js'

/** The parts of the Scribe commands client (`@scribe-ts/commands-client`) that Ledger uses. */
export interface CommandsLike {
  run(input: {
    command: string
    arguments?: Record<string, unknown>
    context?: Record<string, string>
    clientId?: string
  }): Promise<{ status: number; run: { attributes: { result?: unknown } } }>
}

export interface LedgerClientOptions {
  /** The Scribe commands client. The commands run through it. */
  commands: CommandsLike
  /** The mount path of the Ledger routes, for example `https://api.example.com/ledger`. */
  baseUrl: string
  /** The default is the global `fetch`. */
  fetch?: RequestFetch
  /** Extra headers for each Ledger request, for example the auth header of the host. */
  headers?: () => Record<string, string>
  /** The Ledger topics. Without topics, the client polls the result of a command. */
  topics?: Topics | null
  /** The time limit of a wait for a result, in ms. After it, the result is `pending`. */
  waitMs?: number
  /** The first wait between two polls, in ms. It doubles up to 4 s. */
  pollMs?: number
  /** Gives a new client ID. The default is `crypto.randomUUID()`. */
  newId?: () => string
  /** Waits `ms` milliseconds. Tests give a function that does not wait. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** Wraps each request and each wait. The Ember service gives a test waiter here. */
  track?: <T>(promise: Promise<T>) => Promise<T>
}

export interface RunOptions {
  /** A UUID. The default is a new one. A retry with the same ID applies nothing twice. */
  clientId?: string
  /** False: give the first answer, and do not wait for a `pending` result. */
  wait?: boolean
  waitMs?: number
  signal?: AbortSignal
}

/** An error answer of the Ledger routes. */
export class LedgerHttpError extends Error {
  override readonly name = 'LedgerHttpError'
  constructor(
    readonly status: number,
    readonly errors: Array<{ code?: string; title?: string; detail?: string }>,
  ) {
    super(errors[0]?.title ?? `HTTP ${status}`)
  }

  get code(): string | null {
    return this.errors[0]?.code ?? null
  }
}

export interface EntityState<D> {
  status: 'loading' | 'loaded' | 'error'
  value: PresenterValue<D> | null
  error: unknown
}

export interface EntityWatch<D> {
  readonly state: EntityState<D>
  /** Reads the presenter again. Calls that come during a read make one more read. */
  refresh(): Promise<void>
  stop(): void
}

const WAITING: ReadonlySet<string> = new Set(['pending', 'unfinished'])

const sleepFor = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const abort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort)
  })

/** True when version `a` is after version `b`. Versions are strings of integers. */
export function newerVersion(a: unknown, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || a === '') return false
  if (b == null) return true
  return BigInt(a) > BigInt(b)
}

/**
 * The Ledger client. It runs commands through Scribe, waits on the command topic for an async
 * result, and reads and watches presenters. It has no Ember dependency.
 */
export class LedgerClient {
  readonly options: LedgerClientOptions
  readonly #fetch: RequestFetch
  readonly #track: <T>(promise: Promise<T>) => Promise<T>
  readonly #watched = new Map<string, number>()
  readonly #watchListeners = new Set<(streams: string[]) => void>()

  constructor(options: LedgerClientOptions) {
    this.options = options
    this.#fetch = options.fetch ?? ((request) => fetch(request))
    this.#track = options.track ?? ((promise) => promise)
  }

  get topics(): Topics | null {
    return this.options.topics ?? null
  }

  /**
   * Runs a command. A direct command gives its result in the answer (`201`). For an async
   * command, the client waits on the command topic, up to `waitMs`. The result is the same for
   * both modes. An error answer of Scribe (422, 403, 409) throws the `CommandError` of Scribe.
   */
  run<C extends CommandRef<any, any, any>>(
    command: C,
    args: ArgsOf<C>,
    context?: ContextOf<C>,
    options: RunOptions = {},
  ): Promise<LedgerResult<ReasonOf<C>>> {
    return this.#track(this.#run(command, args, context, options)) as Promise<LedgerResult<ReasonOf<C>>>
  }

  async #run(command: CommandRef<any, any, any>, args: unknown, context: unknown, options: RunOptions): Promise<LedgerResult> {
    const clientId = options.clientId ?? (this.options.newId ?? (() => crypto.randomUUID()))()
    const outcome = await this.options.commands.run({
      command: command.type,
      arguments: (args ?? {}) as Record<string, unknown>,
      context: (context ?? {}) as Record<string, string>,
      clientId,
    })
    const raw = outcome.run.attributes.result
    const result =
      outcome.status === 202 || raw == null
        ? this.#normalize({ commandId: clientId, status: 'pending' }, clientId)
        : this.#normalize(raw, clientId)
    // 200: Scribe had a run with this client ID, and gave its first answer. Nothing ran again.
    const replayed = outcome.status === 200 || result.replayed
    if (options.wait === false || !result.waiting) return { ...result, replayed }
    return { ...(await this.#wait(result, options)), replayed }
  }

  /** Reads the result of a command now. Only the user who sent the command can read it. */
  result(commandId: string): Promise<LedgerResult> {
    return this.#track(this.#get(`/commands/${encodeURIComponent(commandId)}`).then((body) => this.#normalize(body, commandId)))
  }

  /** Waits for a `pending` or `unfinished` result, up to `waitMs`. */
  wait(result: LedgerResult, options: { waitMs?: number; signal?: AbortSignal } = {}): Promise<LedgerResult> {
    return this.#track(this.#wait(result, options))
  }

  /** Reads the value of a presenter for one entity. */
  present<P extends PresenterRef<any>>(presenter: P, id: string): Promise<PresenterValue<DataOf<P>>> {
    return this.#track(
      this.#get(`/presenters/${encodeURIComponent(presenter.name)}/${encodeURIComponent(id)}`) as Promise<PresenterValue<DataOf<P>>>,
    )
  }

  /**
   * Reads a presenter, and reads it again after each change of the entity. With no topics, it
   * reads one time; call `refresh()` to read again. `listener` gets each new state, never in the
   * call of `watch` itself.
   */
  watch<P extends PresenterRef<any>>(
    presenter: P,
    id: string,
    listener: (state: EntityState<DataOf<P>>) => void,
  ): EntityWatch<DataOf<P>> {
    const stream = streamNameOf(presenter, id)
    this.#watched.set(stream, (this.#watched.get(stream) ?? 0) + 1)
    this.#changed()
    const onStop = () => {
      const count = (this.#watched.get(stream) ?? 1) - 1
      if (count > 0) this.#watched.set(stream, count)
      else this.#watched.delete(stream)
      this.#changed()
    }
    return new Watch({ client: this, presenter, id, listener, onStop })
  }

  /** The streams of the entities that the page watches, in the order of their first watch. */
  get watchedStreams(): string[] {
    return [...this.#watched.keys()]
  }

  /** Calls the listener after each change of `watchedStreams`. Gives the function that stops it. */
  onWatchedStreams(listener: (streams: string[]) => void): () => void {
    this.#watchListeners.add(listener)
    return () => this.#watchListeners.delete(listener)
  }

  #changed(): void {
    const streams = this.watchedStreams
    for (const listener of this.#watchListeners) listener(streams)
  }

  #normalize(raw: unknown, commandId: string): LedgerResult {
    const body = (raw ?? {}) as Record<string, unknown>
    const id = typeof body['commandId'] === 'string' ? body['commandId'] : commandId
    const status = (typeof body['status'] === 'string' ? body['status'] : 'pending') as ResultStatus
    return {
      commandId: id,
      status,
      accepted: status === 'accepted',
      rejected: status === 'rejected',
      waiting: WAITING.has(status),
      reason: typeof body['reason'] === 'string' ? body['reason'] : null,
      events: Array.isArray(body['events']) ? (body['events'] as LedgerEvent[]) : [],
      replayed: body['replayed'] === true,
      topic: typeof body['topic'] === 'string' ? body['topic'] : commandTopic(id),
      location: typeof body['location'] === 'string' ? body['location'] : `${this.#base}/commands/${id}`,
    }
  }

  /**
   * The messages of a stream, with the entity after each message when the stream is the stream
   * of an entity. The `inspectAllowed` policy of the server decides (403).
   */
  inspectStream(streamName: string, options: { position?: number; limit?: number } = {}): Promise<InspectedStream> {
    const query = new URLSearchParams()
    if (options.position !== undefined) query.set('position', String(options.position))
    if (options.limit !== undefined) query.set('limit', String(options.limit))
    const suffix = query.size > 0 ? `?${query}` : ''
    return this.#track(this.#get(`/inspect/streams/${encodeURIComponent(streamName)}${suffix}`)) as Promise<InspectedStream>
  }

  /** The streams of a category. The `inspectAllowed` policy of the server decides (403). */
  inspectCategory(category: string): Promise<InspectedCategory> {
    return this.#track(this.#get(`/inspect/categories/${encodeURIComponent(category)}`)) as Promise<InspectedCategory>
  }

  /** The mount path with no slash at its end. */
  get #base(): string {
    return this.options.baseUrl.replace(/\/$/, '')
  }

  /** A relative base URL resolves against the page, as in the Scribe client. */
  #url(path: string): string {
    return new URL(`${this.#base}${path}`, globalThis.location?.href ?? 'http://localhost/').href
  }

  async #get(path: string): Promise<unknown> {
    const headers = { accept: 'application/json', ...(this.options.headers?.() ?? {}) }
    const response = await this.#fetch(new Request(this.#url(path), { headers }))
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!response.ok) {
      const errors = Array.isArray(body?.['errors']) ? (body['errors'] as LedgerHttpError['errors']) : []
      throw new LedgerHttpError(response.status, errors)
    }
    return body
  }

  /** Waits on the command topic: it joins, reads the result one time, then waits for a document. */
  #wait(first: LedgerResult, options: { waitMs?: number; signal?: AbortSignal }): Promise<LedgerResult> {
    if (!first.waiting) return Promise.resolve(first)
    // An abort during the request of the command: the signal sends no event again.
    if (options.signal?.aborted) return Promise.reject(options.signal.reason)
    const waitMs = options.waitMs ?? this.options.waitMs ?? 10_000
    const topics = this.topics
    if (!topics) return this.#poll(first, waitMs, options.signal)

    return new Promise((resolve, reject) => {
      let last = first
      let done = false
      const finish = (result: LedgerResult | null, error?: unknown) => {
        if (done) return
        done = true
        clearTimeout(timer)
        unsubscribe()
        options.signal?.removeEventListener('abort', abort)
        if (result) resolve(result)
        else reject(error)
      }
      const take = (result: LedgerResult) => {
        if (!result.waiting) finish(result)
        else last = result
      }
      const abort = () => finish(null, options.signal?.reason)
      const timer = setTimeout(() => finish(last), waitMs)
      options.signal?.addEventListener('abort', abort)
      // A result can come before the join: the client reads the result after each join.
      const unsubscribe = topics.subscribe(first.topic, {
        document: (document) => {
          if (document.data?.type === 'ledger-command-results') take(this.#normalize(document.data.attributes, first.commandId))
        },
        joined: () => {
          this.#get(`/commands/${encodeURIComponent(first.commandId)}`).then(
            (body) => take(this.#normalize(body, first.commandId)),
            () => undefined,
          )
        },
      })
    })
  }

  async #poll(first: LedgerResult, waitMs: number, signal?: AbortSignal): Promise<LedgerResult> {
    const sleep = this.options.sleep ?? sleepFor
    const deadline = Date.now() + waitMs
    let delay = this.options.pollMs ?? 250
    let last = first
    while (Date.now() < deadline) {
      await sleep(Math.min(delay, Math.max(0, deadline - Date.now())), signal)
      last = this.#normalize(await this.#get(`/commands/${encodeURIComponent(first.commandId)}`), first.commandId)
      if (!last.waiting) return last
      delay = Math.min(delay * 2, 4_000)
    }
    return last
  }
}

interface WatchOptions<D> {
  client: LedgerClient
  presenter: PresenterRef<D>
  id: string
  listener: (state: EntityState<D>) => void
  onStop: () => void
}

class Watch<D> implements EntityWatch<D> {
  state: EntityState<D> = { status: 'loading', value: null, error: null }
  readonly #client: LedgerClient
  readonly #presenter: PresenterRef<D>
  readonly #id: string
  readonly #listener: (state: EntityState<D>) => void
  readonly #unsubscribe: (() => void) | null
  #reading: Promise<void> | null = null
  #again = false
  #stopped = false

  readonly #onStop: () => void

  constructor({ client, presenter, id, listener, onStop }: WatchOptions<D>) {
    this.#client = client
    this.#onStop = onStop
    this.#presenter = presenter
    this.#id = id
    this.#listener = listener
    this.#unsubscribe =
      client.topics?.subscribe(entityTopic(streamNameOf(presenter, id)), {
        document: (document) => {
          if (newerVersion(document.data?.attributes?.['version'], this.state.value?.version)) void this.refresh()
        },
        joined: () => void this.refresh(),
      }) ?? null
    void this.refresh()
  }

  refresh(): Promise<void> {
    if (this.#stopped) return Promise.resolve()
    if (this.#reading) {
      this.#again = true
      return this.#reading
    }
    this.#reading = this.#read().finally(() => {
      this.#reading = null
      if (this.#again) {
        this.#again = false
        void this.refresh()
      }
    })
    return this.#reading
  }

  async #read(): Promise<void> {
    try {
      const value = (await this.#client.present(this.#presenter, this.#id)) as PresenterValue<D>
      // An older answer does not replace a newer value.
      if (this.state.value && !newerVersion(value.version, this.state.value.version) && value.version !== this.state.value.version) return
      this.#set({ status: 'loaded', value, error: null })
    } catch (error) {
      this.#set({ status: 'error', value: this.state.value, error })
    }
  }

  #set(state: EntityState<D>): void {
    if (this.#stopped) return
    this.state = state
    this.#listener(state)
  }

  stop(): void {
    if (this.#stopped) return
    this.#stopped = true
    this.#unsubscribe?.()
    this.#onStop()
  }
}
