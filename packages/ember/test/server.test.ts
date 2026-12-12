// The full path: the Ember client, Scribe, the Ledger runtime, the store, the topics, and back.
import { randomUUID } from 'node:crypto'
import { CommandError, createCommandsClient } from '@scribe-ts/commands-client'
import { createServer, memoryStore } from '@scribe-ts/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { dovetailPublisher, Host, MemoryStore, Runtime } from '../../server/src/index.js'
import { ledgerFetch, scribeCommands } from '../../server/src/scribe.js'
import { pointsHandler, pointsPresenter } from '../../server/test/support/points.js'
import { commandRef, LedgerClient, MemoryTopics, presenterRef } from '../src/client/index.js'

const Open = commandRef<{ accountId: string; owner: string }>('points.open')
const Credit = commandRef<{ creditId: string; points: number }, { points_account: string }, 'duplicate_reference' | 'not_open'>('points.credit')
const Debit = commandRef<{ debitId: string; points: number }, { points_account: string }, 'insufficient_points' | 'not_open'>('points.debit')
const Account = presenterRef<{ balance: number; status: string }>('points_account', 'points')

const flush = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('the Ember client on @ledger-ts/server', () => {
  let runtime: Runtime
  let topics: MemoryTopics
  let serve: (request: Request) => Promise<Response>

  beforeEach(() => {
    topics = new MemoryTopics()
    runtime = new Runtime({
      messageStore: new MemoryStore(),
      handlers: [pointsHandler],
      presenters: [pointsPresenter],
      publisher: dovetailPublisher(topics),
    })
    const user = (request: Request) => {
      const id = request.headers.get('x-user')
      return id ? { id } : null
    }
    const scribe = createServer({ store: memoryStore(), user, commands: scribeCommands({ runtime }) })
    serve = ledgerFetch({ scribe, runtime, user, userId: (value) => (value as { id: string } | null)?.id ?? null })
  })

  const clientFor = (name: string) => {
    const headers = () => ({ 'x-user': name })
    const fetch = (request: Request) => serve(request)
    return new LedgerClient({
      commands: createCommandsClient({ baseUrl: 'http://api.test/scribe', fetch, headers }),
      baseUrl: 'http://api.test/ledger',
      fetch,
      headers,
      topics,
      waitMs: 2_000,
    })
  }

  it('runs a direct command and reads the presenter', async () => {
    const alice = clientFor('alice')
    const opened = await alice.run(Open, { accountId: 'a1', owner: 'alice' })
    expect(opened).toMatchObject({ status: 'accepted', location: `/ledger/commands/${opened.commandId}` })
    const credited = await alice.run(Credit, { creditId: 'c1', points: 25 }, { points_account: 'a1' })
    expect(credited.events.map((event) => event.type)).toEqual(['points.credited'])
    // The version counts each message of the entity stream: the events and the ledger.handled markers.
    expect(await alice.present(Account, 'a1')).toMatchObject({ streamName: 'points-a1', version: '3', data: { balance: 25, status: 'open' } })
  })

  it('gives a rejection with its reason', async () => {
    const alice = clientFor('alice')
    await alice.run(Open, { accountId: 'a1', owner: 'alice' })
    await alice.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' })
    const again = await alice.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' })
    expect(again).toMatchObject({ status: 'rejected', reason: 'duplicate_reference' })
  })

  it('waits on the topic for an async command that a consumer handles', async () => {
    const alice = clientFor('alice')
    await alice.run(Open, { accountId: 'a1', owner: 'alice' })
    await alice.run(Credit, { creditId: 'c1', points: 10 }, { points_account: 'a1' })
    const running = alice.run(Debit, { debitId: 'd1', points: 4 }, { points_account: 'a1' })
    await flush()
    expect(await new Host(runtime).runOnce()).toMatchObject({ handled: 1 })
    const result = await running
    expect(result).toMatchObject({ status: 'accepted' })
    expect(result.events.map((event) => event.type)).toEqual(['points.debited'])
  })

  it('updates a watched entity after each command', async () => {
    const alice = clientFor('alice')
    await alice.run(Open, { accountId: 'a1', owner: 'alice' })
    const watch = alice.watch(Account, 'a1', () => undefined)
    await flush()
    expect(watch.state.value?.data).toEqual({ balance: 0, status: 'open' })
    await alice.run(Credit, { creditId: 'c1', points: 7 }, { points_account: 'a1' })
    await flush()
    expect(watch.state.value).toMatchObject({ version: '3', data: { balance: 7 } })
    watch.stop()
  })

  it('throws the Scribe errors', async () => {
    const alice = clientFor('alice')
    const clientId = randomUUID()
    await alice.run(Open, { accountId: 'a1', owner: 'alice' }, undefined, { clientId })
    const conflict = await clientFor('bob').run(Open, { accountId: 'a1', owner: 'bob' }, undefined, { clientId }).catch((error) => error)
    expect(conflict).toBeInstanceOf(CommandError)
    expect(conflict).toMatchObject({ status: 409, code: 'bad-header' })
    const invalid = await alice.run(Credit, { creditId: 'c2' } as never, { points_account: 'a1' }).catch((error) => error)
    expect(invalid).toMatchObject({ status: 422 })
  })

  it('does not give the result of a command to another user', async () => {
    const opened = await clientFor('alice').run(Open, { accountId: 'a1', owner: 'alice' })
    await expect(clientFor('bob').result(opened.commandId)).rejects.toMatchObject({ status: 404 })
    await expect(clientFor('bob').present(Account, 'a1')).rejects.toMatchObject({ status: 403 })
  })
})
