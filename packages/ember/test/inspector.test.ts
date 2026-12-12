// <LedgerInspector>: the inspect routes of @ledger-ts/server, the client, the model and the template.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createCommandsClient } from '@scribe-ts/commands-client'
import { createServer, memoryStore } from '@scribe-ts/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryStore, Runtime } from '../../server/src/index.js'
import { ledgerFetch, scribeCommands } from '../../server/src/scribe.js'
import { pointsHandler, pointsPresenter } from '../../server/test/support/points.js'
import { commandRef, InspectorModel, LedgerClient, LedgerHttpError, LedgerService, presenterRef } from '../src/index.js'
import { FakeLedger } from '../src/test-support/index.js'

const Open = commandRef<{ accountId: string; owner: string }>('points.open')
const Credit = commandRef<{ creditId: string; points: number }, { points_account: string }>('points.credit')
const Account = presenterRef<{ balance: number }>('points_account', 'points')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('the inspector', () => {
  let serve: (request: Request) => Promise<Response>

  beforeEach(() => {
    const runtime = new Runtime({ messageStore: new MemoryStore(), handlers: [pointsHandler], presenters: [pointsPresenter] })
    const user = (request: Request) => {
      const id = request.headers.get('x-user')
      return id ? { id } : null
    }
    const scribe = createServer({ store: memoryStore(), user, commands: scribeCommands({ runtime }) })
    serve = ledgerFetch({
      scribe,
      runtime,
      user,
      userId: (value) => (value as { id: string } | null)?.id ?? null,
      inspectAllowed: (value) => (value as { id: string } | null)?.id === 'admin',
    })
  })

  const clientFor = (name: string) => {
    const headers = () => ({ 'x-user': name })
    const fetch = (request: Request) => serve(request)
    return new LedgerClient({
      commands: createCommandsClient({ baseUrl: 'http://api.test/scribe', fetch, headers }),
      baseUrl: 'http://api.test/ledger',
      fetch,
      headers,
    })
  }

  async function account() {
    const alice = clientFor('alice')
    await alice.run(Open, { accountId: 'a1', owner: 'alice' })
    await alice.run(Credit, { creditId: 'c1', points: 25 }, { points_account: 'a1' })
    await alice.run(Credit, { creditId: 'c2', points: 5 }, { points_account: 'a1' })
  }

  it('reads a stream and a category through the client', async () => {
    await account()
    const admin = clientFor('admin')
    const stream = await admin.inspectStream('points-a1', { position: 2 })
    expect(stream.messages.map((message) => message.type)).toEqual(['points.credited', 'ledger.handled', 'points.credited', 'ledger.handled'])
    expect(stream.entities?.map((row) => row.entity['balance'])).toEqual([0, 0, 25, 25, 30, 30])
    expect((await admin.inspectCategory('points')).streams.map((row) => row.version)).toEqual(['5'])
    await expect(clientFor('alice').inspectStream('points-a1')).rejects.toBeInstanceOf(LedgerHttpError)
  })

  it('selects the last message, and gives the entity and its changes at each message', async () => {
    await account()
    const model = new InspectorModel(() => clientFor('admin'))
    await model.select('points-a1')
    expect(model.status).toBe('loaded')
    expect(model.rows.at(-1)).toMatchObject({ position: '5', type: 'ledger.handled', selected: true })
    expect(model.entity).toMatchObject({ balance: 30 })
    expect(model.changes).toEqual([])

    model.previous()
    expect(model.selected?.type).toBe('points.credited')
    expect(model.changes).toEqual([{ key: 'balance', before: '25', after: '30' }])
    expect(JSON.parse(model.dataJson)).toMatchObject({ points: 5 })

    model.choose(-4)
    expect(model.selected?.position).toBe('0')
    model.choose(99)
    expect(model.selected?.position).toBe('5')
  })

  it('gives no entity for a command stream, and an error for a user who is not allowed', async () => {
    await account()
    const model = new InspectorModel(() => clientFor('admin'))
    await model.select('points:command-a1')
    expect(model.rows.map((row) => row.type)).toEqual(['points.open', 'points.credit', 'points.credit'])
    expect(model.entity).toBeNull()
    expect(model.entityJson).toBe('')

    const denied = new InspectorModel(() => clientFor('alice'))
    await denied.select('points-a1')
    expect(denied.status).toBe('error')
    expect((denied.error as LedgerHttpError).status).toBe(403)
  })

  it('keeps the answer of the last selection only', async () => {
    await account()
    const model = new InspectorModel(() => clientFor('admin'))
    const first = model.select('points-a1')
    const second = model.select('points:command-a1')
    await Promise.all([first, second])
    expect(model.stream).toBe('points:command-a1')
    expect(model.rows).toHaveLength(3)
  })
})

describe('the streams of the page', () => {
  it('lists the streams that the page watches, after the render', async () => {
    const ledger = new FakeLedger().presenter(Account, 'a1', { balance: 1 }).presenter(Account, 'a2', { balance: 2 })
    const service = LedgerService.create()
    const client = service.configure(ledger.clientOptions())
    const first = client.watch(Account, 'a1', () => undefined)
    const second = client.watch(Account, 'a2', () => undefined)
    const again = client.watch(Account, 'a1', () => undefined)
    expect(service.streamsOnPage).toEqual([])
    await flush()
    expect(service.streamsOnPage).toEqual(['points-a1', 'points-a2'])
    first.stop()
    second.stop()
    second.stop()
    await flush()
    expect(service.streamsOnPage).toEqual(['points-a1'])
    again.stop()
    await flush()
    expect(service.streamsOnPage).toEqual([])
  })
})

describe('the template of <LedgerInspector>', () => {
  it('compiles in strict mode with its scope', () => {
    const source = readFileSync(new URL('../src/components/ledger-inspector.ts', import.meta.url), 'utf8')
    const template = /precompileTemplate\(\s*`([^`]*)`/.exec(source)?.[1]
    expect(template).toBeDefined()
    expect(template).not.toContain('${')
    const compiler = createRequire(import.meta.url)('ember-source/dist/ember-template-compiler.js') as {
      precompile(template: string, options: object): string
    }
    expect(() => compiler.precompile(template!, { strictMode: true, locals: ['on', 'fn'] })).not.toThrow()
    expect(() => compiler.precompile(template!, { strictMode: true, locals: ['fn'] })).toThrow(/on/)
  })
})
