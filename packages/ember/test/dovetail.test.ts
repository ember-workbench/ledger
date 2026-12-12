// The Ember client on a real Dovetail server and connection (in the page), with the topic policy
// of @ledger-ts/server in the authorize hook.
import { randomUUID } from 'node:crypto'
import { Connection } from '@dovetail-ts/core'
import { inPageServer } from '@dovetail-ts/server'
import { createCommandsClient } from '@scribe-ts/commands-client'
import { createServer, memoryStore } from '@scribe-ts/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { authorizeTopic, dovetailPublisher, Host, MemoryStore, Runtime } from '../../server/src/index.js'
import { ledgerFetch, scribeCommands } from '../../server/src/scribe.js'
import { pointsHandler, pointsPresenter } from '../../server/test/support/points.js'
import { commandRef, dovetailTopics, LedgerClient, presenterRef } from '../src/client/index.js'

const Open = commandRef<{ accountId: string; owner: string }>('points.open')
const Credit = commandRef<{ creditId: string; points: number }, { points_account: string }>('points.credit')
const Debit = commandRef<{ debitId: string; points: number }, { points_account: string }>('points.debit')
const Account = presenterRef<{ balance: number; status: string }>('points_account', 'points')

const until = async (check: () => boolean, ms = 2_000) => {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('The condition did not become true')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('the Ember client on Dovetail', () => {
  let runtime: Runtime
  let page: ReturnType<typeof inPageServer<{ id: string }>>
  const connections: Connection[] = []

  beforeEach(() => {
    const user = (request: Request) => {
      const id = request.headers.get('x-user')
      return id ? { id } : null
    }
    const userId = (value: unknown) => (value as { id: string } | null)?.id ?? null
    let options: Parameters<typeof authorizeTopic>[0]
    page = inPageServer<{ id: string }>({
      authenticate: (token) => (token ? { id: token } : null),
      authorize: async (who, room, action) => (await authorizeTopic(options, who, room, action)) ?? false,
      onWarning: () => undefined,
    })
    runtime = new Runtime({
      messageStore: new MemoryStore(),
      handlers: [pointsHandler],
      presenters: [pointsPresenter],
      publisher: dovetailPublisher(page.server),
    })
    options = { runtime, user, userId }
    const scribe = createServer({ store: memoryStore(), user, commands: scribeCommands({ runtime }) })
    serve = ledgerFetch({ scribe, runtime, user, userId })
  })

  afterEach(() => {
    for (const connection of connections.splice(0)) connection.close()
  })

  let serve: (request: Request) => Promise<Response>
  const clientFor = (name: string) => {
    const connection = new Connection({ transport: () => page.connect(), network: page.network, getToken: () => name })
    connection.connect()
    connections.push(connection)
    const headers = () => ({ 'x-user': name })
    const fetch = (request: Request) => serve(request)
    const client = new LedgerClient({
      commands: createCommandsClient({ baseUrl: 'http://api.test/scribe', fetch, headers }),
      baseUrl: 'http://api.test/ledger',
      fetch,
      headers,
      topics: dovetailTopics(connection),
      waitMs: 2_000,
    })
    return { client, connection }
  }

  it('gives the result of an async command through the command topic', async () => {
    const { client, connection } = clientFor('alice')
    await client.run(Open, { accountId: 'a1', owner: 'alice' })
    await client.run(Credit, { creditId: 'c1', points: 10 }, { points_account: 'a1' })
    const clientId = randomUUID()
    const joined = new Promise<void>((resolve) => connection.onJoin(`ledger.command.${clientId}`, resolve))
    const running = client.run(Debit, { debitId: 'd1', points: 3 }, { points_account: 'a1' }, { clientId })
    // The consumer runs after the server acked the join of the command topic.
    await joined
    await new Host(runtime).runOnce()
    expect(await running).toMatchObject({ status: 'accepted' })
  })

  it('updates a watched entity through the entity topic', async () => {
    const { client } = clientFor('alice')
    await client.run(Open, { accountId: 'a1', owner: 'alice' })
    const watch = client.watch(Account, 'a1', () => undefined)
    await until(() => watch.state.status === 'loaded')
    await client.run(Credit, { creditId: 'c1', points: 6 }, { points_account: 'a1' })
    await until(() => watch.state.value?.data.balance === 6)
    watch.stop()
  })

  it('does not let another user join the topics', async () => {
    const alice = clientFor('alice')
    const opened = await alice.client.run(Open, { accountId: 'a1', owner: 'alice' })
    const bob = clientFor('bob')
    await expect(bob.connection.join(opened.topic)).rejects.toBeTruthy()
    await expect(bob.connection.join('ledger.entity.points-a1')).rejects.toBeTruthy()
    await expect(alice.connection.join('ledger.entity.points-a1')).resolves.toBeUndefined()
  })
})
