import { AsyncLocalStorage } from 'node:async_hooks'
import type { CommandType } from './message.js'
import { commandTopic, entityTopic } from './publisher.js'
import { resultJson, type Result } from './result.js'
import type { Runtime } from './runtime.js'
import { categoryOf, idOf, streamName } from './stream-name.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The state of one request. */
export const requestState = new AsyncLocalStorage<{ clientId: string | null }>()

/** The `X-Command-Client-Id` of the request. It becomes the message ID of the command. */
export const currentClientId = (): string | null => requestState.getStore()?.clientId ?? null

/** Runs a fetch handler with the client ID of its request in `requestState`. */
export function withClientId(fetch: (request: Request) => Promise<Response>) {
  return (request: Request): Promise<Response> => {
    const value = request.headers.get('x-command-client-id')?.trim() ?? ''
    return requestState.run({ clientId: UUID.test(value) ? value.toLowerCase() : null }, () => fetch(request))
  }
}

export interface LedgerHttpOptions {
  runtime: Runtime
  /** The user of a request. The host gives it. */
  user(request: Request): unknown | Promise<unknown>
  /** The ID of a user, as a string. */
  userId(user: unknown): string | null
  /** The mount path of the Ledger routes. The default is `/ledger`. */
  mount?: string
}

/** The body of a run or of a result: the result, the topic and the location. */
export function resultResponse(result: Result, mount = '/ledger'): Record<string, unknown> {
  return { ...resultJson(result), topic: commandTopic(result.commandId), location: `${mount}/commands/${result.commandId}` }
}

/** True when the user sent the command. */
export async function commandAllowed(options: LedgerHttpOptions, user: unknown, commandId: string): Promise<boolean> {
  const command = await options.runtime.messageStore.messageById(commandId)
  const id = user == null ? null : options.userId(user)
  return command !== null && id !== null && String(command.metadata['userId'] ?? '') === id
}

/** True when a presenter of the category of the stream allows the user. */
export async function entityAllowed(options: LedgerHttpOptions, user: unknown, stream: string): Promise<boolean> {
  const category = categoryOf(stream)
  const id = idOf(stream) ?? ''
  for (const presenter of options.runtime.presenters.values()) {
    if (presenter.category === category && presenter.allowed && (await presenter.allowed(user, id))) return true
  }
  return false
}

/**
 * The policy of the Ledger topics, for the `authorize` hook of Dovetail. Gives null for a room
 * that is not a Ledger topic. A client can only join a Ledger topic.
 */
export async function authorizeTopic(options: LedgerHttpOptions, user: unknown, room: string, action = 'join'): Promise<boolean | null> {
  const commandPrefix = commandTopic('')
  const entityPrefix = entityTopic('')
  if (!room.startsWith(commandPrefix) && !room.startsWith(entityPrefix)) return null
  if (action !== 'join') return false
  return room.startsWith(commandPrefix)
    ? commandAllowed(options, user, room.slice(commandPrefix.length))
    : entityAllowed(options, user, room.slice(entityPrefix.length))
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const error = (status: number, code: string, title: string) => json(status, { errors: [{ status: String(status), code, title }] })

/**
 * The Ledger routes on the Web `Request` and `Response`:
 *
 *   GET <mount>/commands/:id            the result of a command (only for its user)
 *   GET <mount>/presenters/:name/:id    a presenter of an entity (its `allowed` policy decides)
 *
 * Gives null for a request that is not a Ledger route.
 */
export function ledgerRoutes(options: LedgerHttpOptions) {
  const mount = options.mount ?? '/ledger'
  return async (request: Request): Promise<Response | null> => {
    if (request.method !== 'GET') return null
    const path = new URL(request.url).pathname
    if (!path.startsWith(`${mount}/`)) return null
    const parts = path.slice(mount.length + 1).split('/').map(decodeURIComponent)
    const user = await options.user(request)

    if (parts[0] === 'commands' && parts.length === 2 && parts[1]) {
      if (!(await commandAllowed(options, user, parts[1]))) return error(404, 'not-found', 'Not found')
      return json(200, resultResponse(await options.runtime.result(parts[1]), mount))
    }
    if (parts[0] === 'presenters' && parts.length === 3 && parts[1] && parts[2]) {
      const presenter = options.runtime.presenters.get(parts[1])
      if (!presenter) return error(404, 'not-found', 'Not found')
      if (!presenter.allowed || !(await presenter.allowed(user, parts[2]))) return error(403, 'forbidden', 'Not allowed')
      const fetched = await options.runtime.storeFor(presenter.category).fetch(parts[2])
      return json(200, {
        name: presenter.name,
        id: parts[2],
        streamName: streamName(presenter.category, parts[2]),
        version: fetched.version === null ? null : String(fetched.version),
        data: presenter.present(fetched.entity, options.runtime.clock()),
      })
    }
    return null
  }
}

export type { CommandType }
