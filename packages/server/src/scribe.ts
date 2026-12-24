import { defineCommand, HttpError, type CommandDefinition, type ScribeServer } from '@scribe-ts/server'
import { currentClientId, ledgerRoutes, resultResponse, withClientId, type LedgerHttpOptions } from './http.js'
import type { CommandType } from './message.js'
import type { Runtime } from './runtime.js'

export interface ScribeCommandOptions {
  runtime: Runtime
  /** The ID of a user, as a string. The default reads `user.id`. */
  userId?(user: unknown): string | null
  /** The mount path of the Ledger routes, for the location of a result. */
  mount?: string
}

const defaultUserId = (user: unknown): string | null =>
  user && typeof user === 'object' && 'id' in user ? String((user as { id: unknown }).id) : null

/**
 * The Scribe command definition of a Ledger command. The Scribe ID is the message type, and the
 * arguments schema comes from the fields of the command. The run sends the command to the
 * runtime, with the client ID of the request as its message ID (check 1).
 */
export function scribeCommand(commandType: CommandType<any>, options: ScribeCommandOptions): CommandDefinition {
  const userId = options.userId ?? defaultUserId
  return defineCommand({
    id: commandType.type,
    title: commandType.title ?? commandType.type,
    needs: commandType.needs,
    arguments: commandType.argumentsSchema() as CommandDefinition['arguments'],
    allowed: (user, context) => (commandType.allowed ? commandType.allowed(user, context) : true),
    run: async ({ args, context, user }) => {
      const data: Record<string, unknown> = { ...args }
      if (commandType.entityFrom) data[commandType.idField] = String(context[commandType.entityFrom] ?? '')
      const id = user ? userId(user) : null
      const result = await options.runtime.sendCommand(commandType.type, {
        data,
        id: currentClientId(),
        metadata: id ? { userId: id } : {},
      })
      if (result.replayed) await checkReplay(options.runtime, result.commandId, commandType.type, id)
      return resultResponse(result, options.mount)
    },
  })
}

/** A client ID that names a command of another user, or of another type, gets a 409 with the code bad-header. */
async function checkReplay(runtime: Runtime, commandId: string, type: string, userId: string | null): Promise<void> {
  const command = await runtime.messageStore.messageById(commandId)
  if (command && command.type === type && String(command.metadata['userId'] ?? '') === (userId ?? '')) return
  throw new HttpError(409, [
    {
      status: '409',
      code: 'bad-header',
      title: 'The client ID names another command',
      detail: 'Send a new X-Command-Client-Id.',
      source: { header: 'X-Command-Client-Id' },
    },
  ])
}

/** One Scribe command definition for each command of the handlers of the runtime. */
export const scribeCommands = (options: ScribeCommandOptions): CommandDefinition[] =>
  options.runtime.commandTypes.map((commandType) => scribeCommand(commandType, options))

/**
 * One fetch handler for the Scribe routes and the Ledger routes. The Scribe routes run with the
 * client ID of the request in scope.
 *
 *   const ledger = ledgerFetch({ scribe, runtime, user, userId })
 *   app.all('*', (c) => ledger(c.req.raw))           // Hono
 *   export const GET = ledger, POST = ledger          // Next.js
 */
export function ledgerFetch(options: LedgerHttpOptions & { scribe: ScribeServer }) {
  const routes = ledgerRoutes(options)
  const scribe = withClientId((request) => options.scribe.fetch(request))
  return async (request: Request): Promise<Response> => (await routes(request)) ?? scribe(request)
}
