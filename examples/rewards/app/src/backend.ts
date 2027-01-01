// The server of the app. The default runs the Node demo server in this page, so the demo works
// with no server. The others are the demo servers of the repository on localhost.
import { trackedArray } from '@ember/reactive/collections'
import { dovetailPublisher } from '@ledger-ts/server'
import { MemoryTopics, type RequestFetch, type Topics } from '@ledger-ts/ember/client'
import { DemoServer } from 'rewards-demo-node/server'

export type ServerKind = 'page' | 'rails' | 'django' | 'node'

export interface ServerChoice {
  kind: ServerKind
  label: string
  /** The origin of the server. Null: the server runs in this page. */
  origin: string | null
  start: string | null
}

export const SERVERS: ServerChoice[] = [
  { kind: 'page', label: 'Node, in this page', origin: null, start: null },
  {
    kind: 'rails',
    label: 'Rails, localhost:3000',
    origin: 'http://localhost:3000',
    start: 'cd examples/rewards/rails && bundle exec rackup -p 3000',
  },
  {
    kind: 'django',
    label: 'Django, localhost:8000',
    origin: 'http://localhost:8000',
    start: 'cd examples/rewards/django && uv run python manage.py demo_server 8000',
  },
  { kind: 'node', label: 'Node, localhost:4000', origin: 'http://localhost:4000', start: 'pnpm --filter rewards-demo-node start' },
]

/** One command request, as the request list of the page shows it. */
export interface RequestEntry {
  at: string
  command: string
  status: number
  result: string
  replayed: boolean
  clientId: string | null
}

const PAGE_ORIGIN = 'https://demo.ledger.invalid'

export interface Backend {
  readonly choice: ServerChoice
  readonly origin: string
  readonly fetch: RequestFetch
  /** The Ledger topics. Null: the client polls the result of a command. */
  readonly topics: Topics | null
  stop(): Promise<void>
}

/** The requests to the Scribe command-runs route, last first. */
export const requests = trackedArray<RequestEntry>([])

/**
 * Adds the user header to each request, and keeps the command requests in `requests`. The demo
 * has no sign-in: the servers read the user from `X-Demo-User`.
 */
function wrap(send: RequestFetch, user: () => string): RequestFetch {
  return async (request) => {
    const headers = new Headers(request.headers)
    headers.set('x-demo-user', user())
    const clientId = headers.get('x-command-client-id')
    const command = request.method === 'POST' && new URL(request.url).pathname.endsWith('/scribe/command-runs')
    const commandName = command ? await commandOf(request.clone()) : null
    const response = await send(new Request(request, { headers }))
    if (commandName) {
      requests.unshift({ command: commandName, clientId, ...(await outcomeOf(response.clone())) })
      if (requests.length > 12) requests.splice(12)
    }
    return response
  }
}

/** What the request list shows of the response to a command. */
async function outcomeOf(response: Response): Promise<Omit<RequestEntry, 'command' | 'clientId'>> {
  const body = (await response.json().catch(() => null)) as {
    data?: { attributes?: { result?: { status?: string; reason?: string; replayed?: boolean } } }
    errors?: { title?: string }[]
  } | null
  const result = body?.data?.attributes?.result
  return {
    at: new Date().toISOString().slice(11, 19),
    status: response.status,
    result: result ? [result.status, result.reason].filter(Boolean).join(': ') : (body?.errors?.[0]?.title ?? ''),
    // 200: Scribe had this client ID, and gave its first answer again.
    replayed: response.status === 200 || result?.replayed === true,
  }
}

async function commandOf(request: Request): Promise<string> {
  const body = (await request.json().catch(() => null)) as { data?: { attributes?: { command?: string } } } | null
  return body?.data?.attributes?.command ?? '?'
}

/**
 * The Node demo server in this page. The in-memory topics give the results and the entity
 * changes to the client at once, as Dovetail does. The server takes one request at a time: the
 * browser shim of AsyncLocalStorage needs it (shims/async-hooks.ts).
 */
function pageBackend(choice: ServerChoice, user: () => string): Backend {
  const topics = new MemoryTopics()
  const server = new DemoServer({ publisher: dovetailPublisher(topics) })
  server.start(150)
  let queue: Promise<unknown> = Promise.resolve()
  const one: RequestFetch = (request) => {
    const run = queue.then(
      () => server.fetch(request),
      () => server.fetch(request),
    )
    queue = run.catch(() => undefined)
    return run
  }
  return { choice, origin: PAGE_ORIGIN, fetch: wrap(one, user), topics, stop: () => server.stop() }
}

function remoteBackend(choice: ServerChoice, user: () => string): Backend {
  return {
    choice,
    origin: choice.origin!,
    fetch: wrap((request) => globalThis.fetch(request), user),
    topics: null,
    stop: () => Promise.resolve(),
  }
}

export function startBackend(kind: ServerKind, user: () => string): Backend {
  const choice = SERVERS.find((item) => item.kind === kind) ?? SERVERS[0]!
  requests.splice(0)
  return choice.origin ? remoteBackend(choice, user) : pageBackend(choice, user)
}

/** The demo routes of the servers: the views, the accounts and the clock. */
export class DemoApi {
  readonly #backend: Backend

  constructor(backend: Backend) {
    this.#backend = backend
  }

  view<T = Record<string, any>>(name: string, id: string): Promise<T & { exists: boolean }> {
    return this.#get(`/rewards/views/${encodeURIComponent(name)}/${encodeURIComponent(id)}`)
  }

  accounts(): Promise<Array<Record<string, any> & { accountId: string }>> {
    return this.#get('/rewards/accounts')
  }

  async clock(): Promise<string> {
    return ((await this.#get('/rewards/clock')) as { now: string }).now
  }

  async advance(days: number): Promise<{ now: string; sent: number }> {
    return this.#send(
      new Request(`${this.#backend.origin}/rewards/clock`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ days }),
      }),
    )
  }

  #get<T>(path: string): Promise<T> {
    return this.#send(new Request(`${this.#backend.origin}${path}`, { headers: { accept: 'application/json' } }))
  }

  async #send<T>(request: Request): Promise<T> {
    const response = await this.#backend.fetch(request)
    const body = (await response.json().catch(() => null)) as { data?: T; errors?: { title?: string }[] } | null
    if (!response.ok) throw new Error(body?.errors?.[0]?.title ?? `HTTP ${response.status}`)
    return body?.data as T
  }
}
