// The HTTP server of the demo, as a fetch handler. The Rails and Django demos serve the same
// routes (../../README.md):
//
//   POST /scribe/command-runs              a command run (Scribe)
//   GET  /ledger/commands/:id              the result of a command
//   GET  /ledger/presenters/points_account/:id
//   GET  /ledger/inspect/...               the inspector (admin)
//   GET  /rewards/views/:name/:id          a row of a view
//   GET  /rewards/accounts                 the rows of rewards_balances (admin)
//   GET  /rewards/clock                    the time of the demo
//   POST /rewards/clock  { "days": n }     moves the time of the demo, then runs the clocks (admin)
//
// The user is the `X-Demo-User` header: `admin`, or the ID of a member. The demo has no sign-in.
import { createServer, memoryStore } from '@scribe-ts/server'
import { Host, MemoryStore, type MessageStore, type Publisher, type Runtime } from '@ledger-ts/server'
import { ledgerFetch, scribeCommands } from '@ledger-ts/server/scribe'
import { isAdmin, memberOf, type DemoUser } from './domain.js'
import { rewardsRuntime } from './index.js'
import { allBalances, readView, VIEWS } from './views.js'

const DAY_MS = 86_400_000

export interface DemoServerOptions {
  /** The message store. The default is a new MemoryStore. */
  store?: MessageStore
  /** The real clock. The demo adds the days of `POST /rewards/clock` to it. */
  now?: () => Date
  /** Publishes the results and the entity changes. The in-page demo of the app gives its topics here. */
  publisher?: Publisher
}

/** The user of a request, from `X-Demo-User`. */
export function demoUser(request: Request): DemoUser | null {
  const id = request.headers.get('x-demo-user')?.trim()
  if (!id) return null
  return id === 'admin' ? { id, admin: true } : { id }
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, x-command-client-id, x-demo-user',
  'access-control-expose-headers': 'location',
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const problem = (status: number, code: string, title: string) => json(status, { errors: [{ status: String(status), code, title }] })

/** True when the user can read the row of the view: an admin, or the member of the account. */
export function viewAllowed(user: DemoUser | null, name: string, id: string): boolean {
  if (isAdmin(user)) return true
  return user !== null && name !== 'rewards_liability' && memberOf(id) === user.id
}

const notFound = () => problem(404, 'not-found', 'Not found')
const forbidden = () => problem(403, 'forbidden', 'Not allowed')

/** GET /rewards/views/:name/:id */
function viewRoute(request: Request, [name, id, ...more]: string[]): Response {
  if (request.method !== 'GET' || !name || !id || more.length > 0) return notFound()
  if (!VIEWS.some((item) => item.name === name)) return problem(404, 'not-found', 'No view has this name')
  if (!viewAllowed(demoUser(request), name, id)) return forbidden()
  return json(200, { data: readView(name, id) })
}

/** GET /rewards/accounts */
function accountsRoute(request: Request): Response {
  if (request.method !== 'GET') return notFound()
  return isAdmin(demoUser(request)) ? json(200, { data: allBalances() }) : forbidden()
}

/** The days in the body of `POST /rewards/clock`, or null when they are not a whole number from 0 to 3650. */
async function daysOf(request: Request): Promise<number | null> {
  const body = (await request.json().catch(() => null)) as { days?: unknown } | null
  const days = Number(body?.days)
  return Number.isInteger(days) && days >= 0 && days <= 3650 ? days : null
}

export class DemoServer {
  readonly runtime: Runtime
  readonly host: Host
  readonly fetch: (request: Request) => Promise<Response>
  #offsetMs = 0
  #timer: ReturnType<typeof setInterval> | null = null
  #queue: Promise<unknown> = Promise.resolve()

  constructor(options: DemoServerOptions = {}) {
    const realNow = options.now ?? (() => new Date())
    this.runtime = rewardsRuntime(options.store ?? new MemoryStore(), {
      clock: () => new Date(realNow().getTime() + this.#offsetMs),
      allowed: (user, id) => isAdmin(user) || (user != null && memberOf(id) === (user as DemoUser).id),
      ...(options.publisher ? { publisher: options.publisher } : {}),
    })
    this.host = new Host(this.runtime)
    const scribe = createServer({ store: memoryStore(), user: demoUser, commands: scribeCommands({ runtime: this.runtime }) })
    const ledger = ledgerFetch({
      scribe,
      runtime: this.runtime,
      user: demoUser,
      userId: (user) => (user as DemoUser | null)?.id ?? null,
      inspectAllowed: isAdmin,
    })
    this.fetch = async (request) => {
      if (request.method === 'OPTIONS') return this.#cors(new Response(null, { status: 204 }))
      const response = (await this.#demoRoutes(request)) ?? (await ledger(request))
      return this.#cors(response)
    }
  }

  /** The time of the demo. */
  now(): Date {
    return this.runtime.clock()
  }

  /** Rebuilds the views from the store. Call it at start when the store has messages. */
  async rebuildViews(): Promise<void> {
    for (const item of VIEWS) await this.runtime.rebuildView(item.name)
  }

  /** Runs the consumers until a run reads no message: the async commands, the async views and the processes. */
  settle(): Promise<void> {
    return this.#exclusive(async () => {
      for (let round = 0; round < 50; round += 1) {
        const counts = await this.host.consume()
        if (Object.values(counts).reduce((sum, value) => sum + value, 0) === 0) return
      }
    })
  }

  /** Moves the time of the demo, runs the clocks at the new time, and settles. Gives the count of the commands that the clocks sent. */
  async advance(days: number): Promise<number> {
    this.#offsetMs += days * DAY_MS
    const sent = await this.#exclusive(() => this.host.tick())
    await this.settle()
    return sent
  }

  /** Runs the host in this process: the views keep their rows in memory, so they must be in the process of the routes. */
  start(intervalMs = 200): void {
    if (this.#timer) return
    this.#timer = setInterval(() => {
      this.#exclusive(() => this.host.runOnce()).catch((error: unknown) => console.error('The host run failed', error))
    }, intervalMs)
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
    await this.#queue
  }

  /** Runs one host operation at a time: the timer of the host or a request. */
  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn)
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  #cors(response: Response): Response {
    const headers = new Headers(response.headers)
    for (const [key, value] of Object.entries(CORS)) headers.set(key, value)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }

  async #demoRoutes(request: Request): Promise<Response | null> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/rewards/')) return null
    const parts = url.pathname.slice('/rewards/'.length).split('/').map(decodeURIComponent)
    const [route, ...rest] = parts
    if (route === 'views') return viewRoute(request, rest)
    if (route === 'accounts' && rest.length === 0) return accountsRoute(request)
    if (route === 'clock' && rest.length === 0) return this.#clockRoute(request)
    return notFound()
  }

  async #clockRoute(request: Request): Promise<Response> {
    if (request.method === 'GET') return json(200, { data: { now: this.now().toISOString() } })
    if (request.method !== 'POST') return problem(405, 'method-not-allowed', 'Use GET or POST')
    if (!isAdmin(demoUser(request))) return forbidden()
    const days = await daysOf(request)
    if (days === null) return problem(400, 'bad-request', 'days is a whole number from 0 to 3650')
    const sent = await this.advance(days)
    return json(200, { data: { now: this.now().toISOString(), sent } })
  }
}
