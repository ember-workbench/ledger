import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer, memoryStore } from '@scribe-ts/server'
import Ajv2020 from 'ajv/dist/2020.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { conformanceRoot } from '../src/conformance/index.js'
import {
  authorizeTopic,
  contract,
  dovetailPublisher,
  Host,
  MemoryPublisher,
  MemoryStore,
  Runtime,
} from '../src/index.js'
import { ledgerFetch, scribeCommands } from '../src/scribe.js'
import { Open, pointsHandler, pointsPresenter } from './support/points.js'

describe('Scribe and the Ledger routes', () => {
  let store: MemoryStore
  let publisher: MemoryPublisher
  let runtime: Runtime
  let fetch: (request: Request) => Promise<Response>
  const user = (request: Request) => {
    const id = request.headers.get('x-user')
    return id ? { id } : null
  }
  const userId = (value: unknown) => (value as { id: string } | null)?.id ?? null

  beforeEach(() => {
    store = new MemoryStore()
    publisher = new MemoryPublisher()
    runtime = new Runtime({ messageStore: store, handlers: [pointsHandler], presenters: [pointsPresenter], publisher })
    const scribe = createServer({ store: memoryStore(), user, commands: scribeCommands({ runtime }) })
    fetch = ledgerFetch({ scribe, runtime, user, userId, inspectAllowed: (value) => userId(value) === 'admin' })
  })

  async function run(
    command: string,
    options: { arguments?: object; context?: object; user?: string | null; clientId?: string } = {},
  ) {
    const headers: Record<string, string> = {
      'content-type': 'application/vnd.api+json',
      'x-command-client-id': options.clientId ?? randomUUID(),
    }
    const name = options.user === undefined ? 'alice' : options.user
    if (name) headers['x-user'] = name
    const body = { data: { type: 'command-runs', attributes: { command, arguments: options.arguments ?? {}, context: options.context ?? {} } } }
    const response = await fetch(new Request('http://test/scribe/command-runs', { method: 'POST', headers, body: JSON.stringify(body) }))
    const document = (await response.json()) as any
    return { status: response.status, document, result: document?.data?.attributes?.result }
  }

  const get = async (path: string, name: string) => {
    const response = await fetch(new Request(`http://test${path}`, { headers: { 'x-user': name } }))
    return { status: response.status, body: (await response.json()) as any }
  }

  const open = (id = 'a1') => run('points.open', { arguments: { accountId: id, owner: 'alice' } })

  it('answers 404 for a path that is not valid percent-encoding', async () => {
    for (const path of ['/ledger/commands/%ZZ', '/ledger/presenters/points_account/%E0%A4%A', '/ledger/inspect/streams/%']) {
      expect(await get(path, 'admin'), path).toMatchObject({ status: 404, body: { errors: [{ code: 'not-found' }] } })
    }
  })

  it('serves the inspect routes to the allowed users', async () => {
    await open('a9')
    await run('points.credit', { arguments: { creditId: 'r9', points: 4 }, context: { points_account: 'a9' } })

    expect((await get('/ledger/inspect/streams/points-a9', 'alice')).status).toBe(403)
    const fromPosition = await get('/ledger/inspect/streams/points-a9?position=2', 'admin')
    expect(fromPosition.status).toBe(200)
    let { body } = fromPosition
    expect(body.messages.map((message: any) => message.type)).toEqual(['points.credited', 'ledger.handled'])
    expect(body.messages[0].position).toBe('2')
    expect(body.entities.map((row: any) => row.entity.balance)).toEqual([0, 0, 4, 4])

    ;({ body } = await get('/ledger/inspect/streams/points:command-a9', 'admin'))
    expect(body.messages.map((message: any) => message.type)).toEqual(['points.open', 'points.credit'])
    expect(body.entities).toBeNull()

    ;({ body } = await get('/ledger/inspect/categories/points', 'admin'))
    expect(body.streams.map((row: any) => [row.streamName, row.version])).toEqual([['points-a9', '3']])
    expect((await get('/ledger/inspect/streams/points-a9?limit=x', 'admin')).status).toBe(400)
  })

  it('answers 201 with the result for a direct command', async () => {
    const clientId = randomUUID()
    const { status, result } = await run('points.open', { arguments: { accountId: 'a1', owner: 'alice' }, clientId })
    expect(status).toBe(201)
    expect(result.status).toBe('accepted')
    expect(result.events.map((event: any) => event.type)).toEqual(['points.opened'])
    expect(result.topic).toBe(`ledger.command.${clientId}`)
    expect(result.location).toBe(`/ledger/commands/${clientId}`)
    const command = await store.messageById(clientId)
    expect(command?.streamName).toBe('points:command-a1')
    expect(command?.metadata['userId']).toBe('alice')
  })

  it('replays the first answer for the same client ID', async () => {
    const clientId = randomUUID()
    const first = await run('points.open', { arguments: { accountId: 'a1', owner: 'alice' }, clientId })
    const again = await run('points.open', { arguments: { accountId: 'a1', owner: 'alice' }, clientId })
    expect(again.result.commandId).toBe(first.result.commandId)
    expect(await store.readStream('points-a1')).toHaveLength(2)
  })

  it.each<[unknown, string | undefined]>([
    [{ id: 'alice' }, 'alice'],
    [{ id: 7 }, '7'],
    [{ id: null }, undefined],
    [{ id: undefined }, undefined],
    [{}, undefined],
  ])('takes the ID of a user from its id: %j', async (person, expected) => {
    const given = () => person as { id: string }
    const scribe = createServer({ store: memoryStore(), user: given, commands: scribeCommands({ runtime }) })
    fetch = ledgerFetch({ scribe, runtime, user: given, userId })
    const { result } = await run('points.open', { arguments: { accountId: 'a1', owner: 'alice' } })
    expect((await store.messageById(result.commandId))?.metadata['userId']).toBe(expected)
  })

  it('compares the user of a replay', async () => {
    const { allowed } = Open
    Object.assign(Open, { allowed: () => true })
    const clientId = randomUUID()
    await runtime.sendCommand('points.open', { id: clientId, data: { accountId: 'a1', owner: 'alice' } })
    const { status } = await run('points.open', { arguments: { accountId: 'a2', owner: 'bob' }, user: null, clientId })
    Object.assign(Open, { allowed })
    expect(status).toBe(409)
  })

  it('answers 409 for the client ID of another user', async () => {
    const clientId = randomUUID()
    await run('points.open', { arguments: { accountId: 'a1', owner: 'alice' }, clientId })
    const { status, document } = await run('points.open', { arguments: { accountId: 'a1', owner: 'bob' }, user: 'bob', clientId })
    expect(status).toBe(409)
    expect(document.errors[0].source.header).toBe('X-Command-Client-Id')
  })

  it('takes the entity ID from the context, and a rejection is a result', async () => {
    await open()
    const args = { creditId: 'r1', points: 10 }
    expect((await run('points.credit', { arguments: args, context: { points_account: 'a1' } })).result.status).toBe('accepted')
    const second = await run('points.credit', { arguments: args, context: { points_account: 'a1' } })
    expect(second.status).toBe(201)
    expect(second.result).toMatchObject({ status: 'rejected', reason: 'duplicate_reference' })
  })

  it('lets Scribe check the arguments, the needs and the policy before a write', async () => {
    expect((await run('points.credit', { arguments: { creditId: 'r1' }, context: { points_account: 'a1' } })).status).toBe(422)
    expect((await run('points.credit', { arguments: { creditId: 'r1', points: 5 } })).status).toBe(422)
    expect((await run('points.open', { arguments: { accountId: 'a1', owner: 'x' }, user: null })).status).toBe(403)
    expect(await store.readCategory('points:command')).toHaveLength(0)
  })

  it('keeps an async command pending until the host handles it', async () => {
    await open()
    await run('points.credit', { arguments: { creditId: 'r1', points: 10 }, context: { points_account: 'a1' } })
    const clientId = randomUUID()
    const { result } = await run('points.debit', { arguments: { debitId: 'd1', points: 4 }, context: { points_account: 'a1' }, clientId })
    expect(result.status).toBe('pending')
    expect((await get(`/ledger/commands/${clientId}`, 'alice')).body.status).toBe('pending')

    expect((await new Host(runtime).runOnce())['handled']).toBe(1)
    const done = await get(`/ledger/commands/${clientId}`, 'alice')
    expect(done.body.status).toBe('accepted')
    expect(done.body.events.map((event: any) => event.type)).toEqual(['points.debited'])
    expect(publisher.on(`ledger.command.${clientId}`).map((payload) => payload['status'])).toEqual(['accepted'])
  })

  it('serves a result only to its user', async () => {
    const clientId = randomUUID()
    await run('points.open', { arguments: { accountId: 'a1', owner: 'alice' }, clientId })
    expect((await get(`/ledger/commands/${clientId}`, 'bob')).status).toBe(404)
    expect((await get(`/ledger/commands/${randomUUID()}`, 'alice')).status).toBe(404)
  })

  it('serves a presenter with its policy', async () => {
    await open()
    const alice = await get('/ledger/presenters/points_account/a1', 'alice')
    expect(alice.status).toBe(200)
    expect(alice.body).toMatchObject({ streamName: 'points-a1', version: '1', data: { balance: 0, status: 'open' } })
    expect((await get('/ledger/presenters/points_account/a1', 'bob')).status).toBe(403)
    expect((await get('/ledger/presenters/nothing/a1', 'alice')).status).toBe(404)
  })

  it('has a policy for the Dovetail topics', async () => {
    const clientId = randomUUID()
    await run('points.open', { arguments: { accountId: 'a1', owner: 'alice' }, clientId })
    const options = { runtime, user, userId }
    expect(await authorizeTopic(options, { id: 'alice' }, `ledger.command.${clientId}`)).toBe(true)
    expect(await authorizeTopic(options, { id: 'bob' }, `ledger.command.${clientId}`)).toBe(false)
    expect(await authorizeTopic(options, { id: 'alice' }, 'ledger.entity.points-a1')).toBe(true)
    expect(await authorizeTopic(options, { id: 'bob' }, 'ledger.entity.points-a1')).toBe(false)
    expect(await authorizeTopic(options, { id: 'alice' }, 'ledger.entity.points-a1', 'write')).toBe(false)
    expect(await authorizeTopic(options, { id: 'alice' }, 'note:1')).toBeNull()
  })

  it.each([null, { id: '' }, { id: 'undefined' }, { id: 'null' }])(
    'compares the user of a command: %j',
    async (guest) => {
      const { commandId } = await runtime.sendCommand('points.open', { data: { accountId: 'a1', owner: 'alice' } })
      expect(await authorizeTopic({ runtime, user, userId }, guest, `ledger.command.${commandId}`)).toBe(false)
    },
  )

  it('sends JSON:API documents to Dovetail', () => {
    const server = new MemoryPublisher()
    const dovetail = dovetailPublisher(server)
    dovetail.publish('ledger.command.c1', { status: 'accepted' })
    dovetail.publish('ledger.entity.points-a1', { stream: 'points-a1', version: '3' })
    expect(server.on('ledger.command.c1')[0]).toEqual({ data: { type: 'ledger-command-results', id: 'c1', attributes: { status: 'accepted' } } })
    expect(server.on('ledger.entity.points-a1')[0]).toMatchObject({ data: { type: 'ledger-entity-changes', id: 'points-a1' } })
  })

  it('lists the Ledger commands in the Scribe catalog', async () => {
    const { body } = await get('/scribe/commands', 'alice')
    const commands = Object.fromEntries(body.data.map((command: any) => [command.id, command.attributes]))
    expect(Object.keys(commands).sort()).toEqual(['points.credit', 'points.debit', 'points.open'])
    expect(commands['points.credit'].title).toBe('Credit points')
    expect(commands['points.credit'].needs).toEqual(['points_account'])
    expect(Object.keys(commands['points.credit'].arguments.properties)).not.toContain('accountId')
  })

  it('exports a contract with the fields of the schema', () => {
    const exported = contract(runtime) as any
    const schema = JSON.parse(readFileSync(join(conformanceRoot(), 'contract.schema.json'), 'utf8'))
    const validate = new Ajv2020({ strict: false }).compile(schema)
    expect(validate(exported) ? [] : validate.errors).toEqual([])
    const credit = exported.commands.find((command: any) => command.type === 'points.credit')
    expect(credit.reservation).toEqual({ category: 'creditReference', field: 'creditId' })
    expect(credit.entityFrom).toBe('points_account')
    expect(exported.commands.find((command: any) => command.type === 'points.open').entityFrom).toBeUndefined()
    expect(exported.commands.find((command: any) => command.type === 'points.debit').mode).toBe('async')
  })
})
