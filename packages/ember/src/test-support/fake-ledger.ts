import { createCommandsClient } from '@scribe-ts/commands-client'
import type { LedgerClientOptions } from '../client/client.js'
import { MemoryTopics } from '../client/topics.js'
import {
  commandTopic,
  entityTopic,
  type LedgerEvent,
  type PresenterRef,
  type RequestFetch,
  type ResultStatus,
} from '../client/types.js'

/** An event of a fake answer. The fake gives the ID and the positions. */
export interface FakeEvent {
  type: string
  data?: Record<string, unknown>
  streamName?: string
}

/** The answer of the fake server to one command. */
export type FakeAnswer =
  | { status: 'accepted'; events?: FakeEvent[] }
  | { status: 'rejected'; reason: string; events?: FakeEvent[] }
  | { status: 'pending' | 'unfinished' }
  | { error: { status: number; code: string; title?: string; detail?: string } }

export interface FakeRun {
  clientId: string
  command: string
  arguments: Record<string, unknown>
  context: Record<string, string>
  result: Record<string, unknown> | null
}

export interface FakeLedgerOptions {
  /** The mount path of Scribe. The default is `/scribe`. */
  scribeUrl?: string
  /** The mount path of the Ledger routes. The default is `/ledger`. */
  ledgerUrl?: string
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/vnd.api+json' } })

const errorBody = (status: number, code: string, title: string, detail?: string) => ({
  errors: [{ status: String(status), code, title, ...(detail ? { detail } : {}) }],
})

const notFound = (title = 'Not found') => json(404, errorBody(404, 'not-found', title))

/** The run of a request to Scribe, with no result. */
async function readRun(request: Request): Promise<FakeRun> {
  const clientId = request.headers.get('x-command-client-id') ?? ''
  const body = (await request.json()) as { data: { attributes: { command: string; arguments?: object; context?: object } } }
  const attributes = body.data.attributes
  return {
    clientId,
    command: attributes.command,
    arguments: (attributes.arguments ?? {}) as Record<string, unknown>,
    context: (attributes.context ?? {}) as Record<string, string>,
    result: null,
  }
}

/**
 * A fake Ledger server for Ember tests. It answers the Scribe command runs and the Ledger routes
 * from answers that the test gives, and sends the topics in memory. It runs in the browser.
 *
 *   const ledger = new FakeLedger()
 *   ledger.command('points.redeem', { status: 'accepted', events: [{ type: 'points.redeemed' }] })
 *   ledger.presenter(Wallet, 'a1', { available: 40 })
 *   this.owner.lookup('service:ledger').configure(ledger.clientOptions())
 */
export class FakeLedger {
  readonly topics = new MemoryTopics()
  readonly runs: FakeRun[] = []
  readonly scribeUrl: string
  readonly ledgerUrl: string
  readonly #answers = new Map<string, FakeAnswer | ((run: FakeRun) => FakeAnswer)>()
  readonly #results = new Map<string, Record<string, unknown>>()
  /** The first answer of each client ID, as the reply table of Scribe keeps it. */
  readonly #replies = new Map<string, Record<string, unknown>>()
  readonly #presenters = new Map<string, { category: string; values: Map<string, { version: bigint; data: unknown }> }>()
  #position = 0n

  constructor(options: FakeLedgerOptions = {}) {
    this.scribeUrl = (options.scribeUrl ?? '/scribe').replace(/\/$/, '')
    this.ledgerUrl = (options.ledgerUrl ?? '/ledger').replace(/\/$/, '')
  }

  /** Sets the answer to each run of a command. */
  command(type: string, answer: FakeAnswer | ((run: FakeRun) => FakeAnswer)): this {
    this.#answers.set(type, answer)
    return this
  }

  /**
   * Sets the value of a presenter for one entity. Each later call is a new version of the
   * entity, and the fake sends it on the entity topic.
   */
  presenter<D>(presenter: PresenterRef<D> | { name: string; category: string }, id: string, data: D): this {
    const entry = this.#presenters.get(presenter.name) ?? { category: presenter.category, values: new Map() }
    this.#presenters.set(presenter.name, entry)
    const before = entry.values.get(id)
    const version = (before?.version ?? -1n) + 1n
    entry.values.set(id, { version, data })
    if (before) {
      const stream = `${entry.category}-${id}`
      this.topics.publish(entityTopic(stream), {
        data: { type: 'ledger-entity-changes', id: stream, attributes: { stream, version: String(version) } },
      })
    }
    return this
  }

  /** Finishes a `pending` or `unfinished` command, and sends its result on the command topic. */
  finish(commandId: string, answer: FakeAnswer): this {
    const result = this.#result(commandId, answer)
    if (!result) throw new Error('finish() takes an accepted or a rejected answer')
    this.#results.set(commandId, result)
    this.topics.publish(commandTopic(commandId), {
      data: { type: 'ledger-command-results', id: commandId, attributes: result },
    })
    return this
  }

  /** The options of a `LedgerClient` or of `LedgerService.configure()` on this fake. */
  clientOptions(options: Partial<LedgerClientOptions> = {}): LedgerClientOptions {
    return {
      commands: createCommandsClient({ baseUrl: this.scribeUrl, fetch: this.fetch }),
      baseUrl: this.ledgerUrl,
      fetch: this.fetch,
      topics: this.topics,
      ...options,
    }
  }

  readonly fetch: RequestFetch = async (request) => {
    const path = new URL(request.url, 'http://localhost/').pathname
    if (request.method === 'POST' && path === `${this.scribeUrl}/command-runs`) return this.#run(request)
    if (request.method === 'GET' && path.startsWith(`${this.ledgerUrl}/`)) {
      return this.#read(path.slice(this.ledgerUrl.length + 1).split('/').map(decodeURIComponent)) ?? notFound()
    }
    return notFound()
  }

  /** The answer of a Ledger route, or null for a route or a value that the fake does not have. */
  #read(parts: string[]): Response | null {
    const [route, first = '', second = ''] = parts
    if (route === 'commands' && parts.length === 2) {
      const result = this.#results.get(first)
      return result ? json(200, this.#response(result)) : null
    }
    if (route === 'presenters' && parts.length === 3) return this.#present(first, second)
    return null
  }

  #present(name: string, id: string): Response | null {
    const entry = this.#presenters.get(name)
    const value = entry?.values.get(id)
    if (!entry || !value) return null
    return json(200, { name, id, streamName: `${entry.category}-${id}`, version: String(value.version), data: value.data })
  }

  async #run(request: Request): Promise<Response> {
    const run = await readRun(request)
    const { clientId } = run
    // Scribe answers a client ID that it has with 200 and its first answer (a Scribe reply), even
    // when the result changed after it.
    const earlier = this.#replies.get(clientId)
    if (earlier) return this.#runResponse(run, earlier, 200)

    const configured = this.#answers.get(run.command)
    if (!configured) return notFound(`The fake has no answer for ${run.command}`)
    const answer = typeof configured === 'function' ? configured(run) : configured
    if ('error' in answer) {
      const { status, code, title, detail } = answer.error
      return json(status, errorBody(status, code, title ?? code, detail))
    }
    const result = this.#result(clientId, answer) ?? this.#base(clientId, answer.status)
    this.#results.set(clientId, result)
    this.#replies.set(clientId, result)
    this.runs.push({ ...run, result })
    return this.#runResponse(run, result)
  }

  #runResponse(run: FakeRun, result: Record<string, unknown>, status = 201): Response {
    return json(status, {
      data: {
        type: 'command-runs',
        id: run.clientId,
        attributes: { command: run.command, arguments: run.arguments, context: run.context, status: 'done', result: this.#response(result) },
      },
    })
  }

  #response(result: Record<string, unknown>): Record<string, unknown> {
    const id = String(result['commandId'])
    return { ...result, topic: commandTopic(id), location: `${this.ledgerUrl}/commands/${id}` }
  }

  #base(commandId: string, status: ResultStatus): Record<string, unknown> {
    return { commandId, status, reason: null, replayed: false, events: [] }
  }

  #result(commandId: string, answer: FakeAnswer): Record<string, unknown> | null {
    if ('error' in answer || (answer.status !== 'accepted' && answer.status !== 'rejected')) return null
    const events: LedgerEvent[] = (answer.events ?? []).map((event, index) => {
      this.#position += 1n
      return {
        id: `${commandId}-${index}`,
        type: event.type,
        streamName: event.streamName ?? 'fake-1',
        position: String(index),
        globalPosition: String(this.#position),
        data: event.data ?? {},
      }
    })
    return {
      ...this.#base(commandId, answer.status),
      reason: answer.status === 'rejected' ? answer.reason : null,
      events,
    }
  }
}
