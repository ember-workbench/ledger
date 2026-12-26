// The Ledger routes and the Scribe commands: each branch that decides an answer.
import type { CommandDefinition } from '@scribe-ts/server'
import { describe, expect, it, vi } from 'vitest'
import { withClientId } from '../src/http.js'
import { ledgerRoutes, MemoryStore, presenter, Runtime, type LedgerHttpOptions } from '../src/index.js'
import { scribeCommand, scribeCommands } from '../src/scribe.js'
import { Credit, Open, pointsHandler, pointsPresenter } from './support/points.js'

const CLIENT_ID = '0f8c7d3e-0000-4000-8000-000000000001'
const hidden = presenter({ name: 'hidden', category: 'points', present: () => ({}) })

function setup(options: Partial<LedgerHttpOptions> = {}) {
  const runtime = new Runtime({ messageStore: new MemoryStore(), handlers: [pointsHandler], presenters: [pointsPresenter, hidden] })
  const user = vi.fn((request: Request) => {
    const id = request.headers.get('x-user')
    return id ? { id } : null
  })
  const userId = (value: unknown) => (value as { id: string } | null)?.id ?? null
  const routes = ledgerRoutes({ runtime, user, userId, inspectAllowed: async (value) => userId(value) === 'admin', ...options })
  const get = async (path: string, name = 'admin', method = 'GET') => {
    const response = await routes(new Request(`http://test${path}`, { method, headers: { 'x-user': name } }))
    return response && { status: response.status, type: response.headers.get('content-type'), body: await response.json() }
  }
  return { runtime, user, get }
}

const error = (status: number, code: string, title: string) => ({
  status,
  type: 'application/json',
  body: { errors: [{ status: String(status), code, title }] },
})

describe('ledgerRoutes', () => {
  it('gives null for a request that is not a Ledger route', async () => {
    const { get, user } = setup()
    for (const path of ['/', '/ledger', '/ledgers/commands/1', '/other/ledger/commands/1']) expect(await get(path), path).toBeNull()
    expect(await get('/ledger/commands/1', 'admin', 'POST')).toBeNull()
    expect(user).not.toHaveBeenCalled()
    for (const path of [
      '/ledger/',
      '/ledger/commands',
      '/ledger/commands/',
      '/ledger/commands/1/2',
      '/ledger/presenters/points_account',
      '/ledger/presenters/points_account/',
      '/ledger/presenters//a1',
      '/ledger/presenters/points_account/a1/b',
      '/ledger/inspect/streams',
      '/ledger/inspect/streams/',
      '/ledger/inspect/other/a-1',
      '/ledger/inspect/streams/a-1/b',
      '/ledger/other/1',
    ])
      expect(await get(path), path).toBeNull()
  })

  it('serves a presenter with its version, on the mount path', async () => {
    const { get, runtime } = setup({ mount: '/api/ledger' })
    const path = '/api/ledger/presenters/points_account/a%2F1'
    const answer = { name: 'points_account', id: 'a/1', streamName: 'points-a/1' }
    expect((await get(path, 'alice'))?.body).toEqual({ ...answer, version: null, data: { balance: 0, status: null } })
    const command = await runtime.sendCommand('points.open', { data: { accountId: 'a/1', owner: 'x' }, metadata: { userId: 'alice' } })
    expect((await get(path, 'alice'))?.body).toEqual({ ...answer, version: '1', data: { balance: 0, status: 'open' } })
    const result = await get(`/api/ledger/commands/${command.commandId}`, 'alice')
    expect(result).toMatchObject({ status: 200, type: 'application/json', body: { location: `/api/ledger/commands/${command.commandId}` } })
  })

  it('refuses a presenter with no policy, and a user that the policy refuses', async () => {
    const { get } = setup()
    expect(await get('/ledger/presenters/hidden/a1', 'alice')).toEqual(error(403, 'forbidden', 'Not allowed'))
    expect(await get('/ledger/presenters/points_account/a1', 'bob')).toEqual(error(403, 'forbidden', 'Not allowed'))
    expect(await get('/ledger/presenters/constructor/a1', 'alice')).toEqual(error(404, 'not-found', 'Not found'))
    expect(await get('/ledger/commands/none', 'alice')).toEqual(error(404, 'not-found', 'Not found'))
  })

  it('checks the policy of the inspect routes before the path', async () => {
    const forbidden = error(403, 'forbidden', 'Not allowed')
    expect(await setup({ inspectAllowed: undefined }).get('/ledger/inspect/streams/a-1')).toEqual(forbidden)
    expect(await setup().get('/ledger/inspect/streams/a-1', 'alice')).toEqual(forbidden)
    expect(await setup().get('/ledger/inspect/other/a-1', 'alice')).toEqual(forbidden)
    expect(await setup().get('/ledger/inspect/streams/points')).toEqual(error(404, 'not-found', 'Not found'))
  })

  it('reads the position and the limit of an inspected stream', async () => {
    const { get, runtime } = setup()
    await runtime.messageStore.write(
      Array.from({ length: 1005 }, (_, index) => ({ type: String(index) })),
      'other-1',
    )
    const types = async (query: string) =>
      (await get(`/ledger/inspect/streams/other-1${query}`))?.body.messages.map((message: { type: string }) => message.type)
    expect(await types('?position=3&limit=2')).toEqual(['3', '4'])
    expect(await types('')).toHaveLength(100)
    expect(await types('?position=&limit=')).toHaveLength(100)
    expect(await types('?limit=5000')).toHaveLength(1000)
    expect(await types('?limit=0')).toHaveLength(1)
    expect(await types('?limit=-3')).toHaveLength(1)
    const bad = error(400, 'bad-request', 'Not a number')
    for (const query of ['?position=x', '?position=1.5', '?limit=x', '?limit=1.5'])
      expect(await get(`/ledger/inspect/streams/other-1${query}`), query).toEqual(bad)
  })
})

type RunContext = Parameters<NonNullable<CommandDefinition['run']>>[0]

describe('scribeCommand', () => {
  const run = (definition: CommandDefinition, input: Partial<RunContext>, clientId = CLIENT_ID) =>
    withClientId(async () => {
      const context = { args: {}, context: {}, user: null, ifMatch: null, client: null, checkVersion: () => {}, ...input }
      const result = await definition.run?.(context)
      return Response.json(result)
    })(new Request('http://test/', { headers: { 'x-command-client-id': clientId } })).then((response) => response.json())

  it('sends the arguments, the entity ID of the context and the user', async () => {
    const { runtime } = setup()
    const [open, credit] = scribeCommands({ runtime, mount: '/m' })
    const opened = await run(open!, { args: { accountId: 'a1', owner: 'x' }, user: { id: '7' } })
    expect(opened).toMatchObject({ commandId: CLIENT_ID, status: 'accepted', replayed: false, location: `/m/commands/${CLIENT_ID}` })
    expect((await runtime.messageStore.messageById(CLIENT_ID))?.metadata['userId']).toBe('7')
    const other = '0f8c7d3e-0000-4000-8000-000000000002'
    const credited = await run(credit!, { args: { creditId: 'c', points: 3 }, context: { points_account: 'a1' } }, other)
    expect(credited.status).toBe('accepted')
    const command = await runtime.messageStore.messageById(other)
    expect(command?.data).toMatchObject({ accountId: 'a1', creditId: 'c', points: 3 })
    expect(command?.metadata).not.toHaveProperty('userId')
  })

  it('makes a new ID for a client ID that is not a UUID', async () => {
    const { runtime } = setup()
    const { commandId } = await run(scribeCommand(Open, { runtime }), { args: { accountId: 'a1', owner: 'x' } }, 'mine')
    expect(commandId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('replays a command only for its user and its type', async () => {
    const { runtime } = setup()
    const args = { accountId: 'a1', owner: 'x' }
    const open = scribeCommand(Open, { runtime, userId: (user) => (user as { name: string }).name })
    const alice = { id: '1', name: 'alice' }
    await run(open, { args, user: alice })
    expect(await run(open, { args, user: alice }, CLIENT_ID.toUpperCase())).toMatchObject({ commandId: CLIENT_ID, replayed: true })
    const conflict = { status: 409, errors: [{ status: '409', code: 'bad-header', source: { header: 'X-Command-Client-Id' } }] }
    await expect(run(open, { args, user: { id: '2', name: 'bob' } })).rejects.toMatchObject(conflict)
    await expect(run(open, { args })).rejects.toMatchObject(conflict)
    const credit = scribeCommand(Credit, { runtime, userId: () => 'alice' })
    await expect(run(credit, { args: { creditId: 'c', points: 1 }, context: { points_account: 'a1' }, user: alice })).rejects.toMatchObject(
      conflict,
    )
  })

  it('compares the user of a replay', async () => {
    const { runtime } = setup()
    const open = scribeCommand(Open, { runtime })
    const args = { accountId: 'a1', owner: 'x' }
    await run(open, { args })
    await expect(run(open, { args })).rejects.toMatchObject({ status: 409 })
  })
})
