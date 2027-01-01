import { CommandError } from '@scribe-ts/commands-client'
import { describe, expect, it } from 'vitest'
import { commandRef, dovetailTopics, entityTopic, type EntityState, LedgerClient, LedgerHttpError, presenterRef } from '../src/client/index.js'
import { FakeLedger } from '../src/test-support/index.js'

const Credit = commandRef<{ creditId: string; points: number }, { points_account: string }, 'not_open'>('points.credit')
const Debit = commandRef<{ debitId: string; points: number }, { points_account: string }, 'insufficient_points'>('points.debit')
const Account = presenterRef<{ balance: number }>('points_account', 'points')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup(options: ConstructorParameters<typeof FakeLedger>[0] = {}) {
  const ledger = new FakeLedger(options)
  const client = new LedgerClient(ledger.clientOptions({ waitMs: 2_000 }))
  return { ledger, client }
}

describe('LedgerClient.run', () => {
  it('gives the result of a direct command', async () => {
    const { ledger, client } = setup()
    ledger.command('points.credit', { status: 'accepted', events: [{ type: 'points.credited', data: { points: 5 } }] })
    const result = await client.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' })
    expect(result).toMatchObject({ status: 'accepted', accepted: true, rejected: false, waiting: false, reason: null })
    expect(result.events.map((event) => event.type)).toEqual(['points.credited'])
    expect(result.topic).toBe(`ledger.command.${result.commandId}`)
    expect(result.location).toBe(`/ledger/commands/${result.commandId}`)
    expect(ledger.runs[0]).toMatchObject({
      clientId: result.commandId,
      command: 'points.credit',
      arguments: { creditId: 'c1', points: 5 },
      context: { points_account: 'a1' },
    })
  })

  it('gives the reason of a rejection', async () => {
    const { ledger, client } = setup()
    ledger.command('points.credit', { status: 'rejected', reason: 'not_open' })
    const result = await client.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' })
    expect(result).toMatchObject({ status: 'rejected', rejected: true, reason: 'not_open' })
  })

  it('replays the result for the same client ID', async () => {
    const { ledger, client } = setup()
    ledger.command('points.credit', { status: 'accepted' })
    const first = await client.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' }, { clientId: 'f0f0f0f0-0000-4000-8000-000000000001' })
    const again = await client.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' }, { clientId: first.commandId })
    expect(again.replayed).toBe(true)
    expect(again.status).toBe('accepted')
    expect(ledger.runs).toHaveLength(1)
  })

  it('keeps replayed after the wait of an async command that ran before', async () => {
    const { ledger, client } = setup()
    ledger.command('points.credit', { status: 'pending' })
    const first = await client.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' }, { wait: false })
    expect(first.replayed).toBe(false)
    ledger.finish(first.commandId, { status: 'accepted' })
    const again = await client.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' }, { clientId: first.commandId })
    expect(again).toMatchObject({ status: 'accepted', replayed: true })
  })

  it('throws the Scribe error of an error answer', async () => {
    const { ledger, client } = setup()
    ledger.command('points.credit', { error: { status: 422, code: 'invalid-arguments', title: 'Invalid' } })
    const error = await client.run(Credit, { creditId: 'c1', points: 5 }, { points_account: 'a1' }).catch((caught) => caught)
    expect(error).toBeInstanceOf(CommandError)
    expect(error).toMatchObject({ status: 422, code: 'invalid-arguments' })
  })

  it('waits on the command topic for an async result', async () => {
    const { ledger, client } = setup()
    ledger.command('points.debit', { status: 'pending' })
    const running = client.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' })
    await flush()
    const run = ledger.runs[0]!
    expect(ledger.topics.subscribers(`ledger.command.${run.clientId}`)).toBe(1)
    ledger.finish(run.clientId, { status: 'accepted', events: [{ type: 'points.debited' }] })
    const result = await running
    expect(result).toMatchObject({ status: 'accepted', commandId: run.clientId })
    expect(ledger.topics.subscribers(`ledger.command.${run.clientId}`)).toBe(0)
  })

  it('reads the result after the join, so a result before the join is not lost', async () => {
    const { ledger, client } = setup()
    ledger.command('points.debit', (run) => {
      // The server finishes the command before the client joins the topic.
      queueMicrotask(() => ledger.finish(run.clientId, { status: 'rejected', reason: 'insufficient_points' }))
      return { status: 'pending' }
    })
    const result = await client.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' })
    expect(result).toMatchObject({ status: 'rejected', reason: 'insufficient_points' })
  })

  it('gives pending after the time limit', async () => {
    const { ledger, client } = setup()
    ledger.command('points.debit', { status: 'pending' })
    const result = await client.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' }, { waitMs: 30 })
    expect(result).toMatchObject({ status: 'pending', waiting: true })
    expect(ledger.topics.subscribers(result.topic)).toBe(0)
    ledger.finish(result.commandId, { status: 'accepted' })
    expect((await client.result(result.commandId)).status).toBe('accepted')
  })

  it('gives the first answer with wait: false, and waits later', async () => {
    const { ledger, client } = setup()
    ledger.command('points.debit', { status: 'pending' })
    const first = await client.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' }, { wait: false })
    expect(first.status).toBe('pending')
    const waiting = client.wait(first)
    await flush()
    ledger.finish(first.commandId, { status: 'accepted' })
    expect((await waiting).status).toBe('accepted')
  })

  it('stops the wait on abort', async () => {
    const { ledger, client } = setup()
    ledger.command('points.debit', { status: 'pending' })
    const controller = new AbortController()
    const running = client.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' }, { signal: controller.signal })
    await flush()
    controller.abort(new Error('left the page'))
    await expect(running).rejects.toThrow('left the page')
    expect(ledger.topics.subscribers(`ledger.command.${ledger.runs[0]!.clientId}`)).toBe(0)
  })

  it.each(['with topics', 'with polls'])('stops at once when the abort came before the wait, %s', async (mode) => {
    const ledger = new FakeLedger()
    const controller = new AbortController()
    const client = new LedgerClient(ledger.clientOptions({ waitMs: 60_000, pollMs: 60_000, ...(mode === 'with polls' ? { topics: null } : {}) }))
    ledger.command('points.debit', () => {
      controller.abort(new Error('left the page'))
      return { status: 'pending' }
    })
    const running = client.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' }, { signal: controller.signal })
    await expect(running).rejects.toThrow('left the page')
    expect(ledger.topics.subscribers(`ledger.command.${ledger.runs[0]!.clientId}`)).toBe(0)
  }, 2_000)

  it('stops the default wait between two polls on an abort, also on one that came during a poll', async () => {
    const ledger = new FakeLedger()
    const during = new AbortController()
    let reads = 0
    const client = new LedgerClient(
      ledger.clientOptions({
        topics: null,
        pollMs: 1,
        fetch: (request) => {
          reads += 1
          during.abort(new Error('left during a poll'))
          return ledger.fetch(request)
        },
      }),
    )
    ledger.command('points.debit', { status: 'pending' })
    const run = (signal: AbortSignal) => client.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' }, { signal, waitMs: 60_000 })
    await expect(run(during.signal)).rejects.toThrow('left during a poll')
    expect(reads).toBe(1)
    const timed = new AbortController()
    const slow = new LedgerClient(ledger.clientOptions({ topics: null, pollMs: 60_000 }))
    const first = await slow.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' }, { wait: false })
    const waiting = slow.wait(first, { signal: timed.signal, waitMs: 60_000 })
    timed.abort(new Error('left during the wait'))
    await expect(waiting).rejects.toThrow('left during the wait')
  }, 2_000)

  it('gives a location for an answer with no location', async () => {
    const commands = { run: async () => ({ status: 202, run: { attributes: {} } }) }
    const run = (baseUrl: string) => new LedgerClient({ commands, baseUrl }).run(Debit, { debitId: 'd1', points: 2 }, undefined, { clientId: 'c1', wait: false })
    expect(await run('/ledger')).toMatchObject({ commandId: 'c1', status: 'pending', replayed: false, topic: 'ledger.command.c1', location: '/ledger/commands/c1' })
    expect((await run('/ledger/')).location).toBe('/ledger/commands/c1')
  })

  it('polls the result when it has no topics', async () => {
    const ledger = new FakeLedger()
    const sleeps: number[] = []
    let polls = 0
    const client = new LedgerClient(
      ledger.clientOptions({
        topics: null,
        pollMs: 100,
        sleep: async (ms) => {
          sleeps.push(ms)
          polls += 1
          if (polls === 3) ledger.finish(ledger.runs[0]!.clientId, { status: 'accepted' })
        },
      }),
    )
    ledger.command('points.debit', { status: 'pending' })
    const result = await client.run(Debit, { debitId: 'd1', points: 2 }, { points_account: 'a1' })
    expect(result.status).toBe('accepted')
    expect(sleeps).toEqual([100, 200, 400])
  })

  it('treats an unfinished direct command as a result to wait for', async () => {
    const { ledger, client } = setup()
    ledger.command('points.credit', (run) => {
      setTimeout(() => ledger.finish(run.clientId, { status: 'accepted' }), 5)
      return { status: 'unfinished' }
    })
    expect((await client.run(Credit, { creditId: 'c1', points: 1 }, { points_account: 'a1' })).status).toBe('accepted')
  })
})

describe('LedgerClient presenters', () => {
  it('reads a presenter, and gives a LedgerHttpError for a missing one', async () => {
    const { ledger, client } = setup()
    ledger.presenter(Account, 'a1', { balance: 10 })
    expect(await client.present(Account, 'a1')).toEqual({
      name: 'points_account',
      id: 'a1',
      streamName: 'points-a1',
      version: '0',
      data: { balance: 10 },
    })
    const error = await client.present(Account, 'a2').catch((caught) => caught)
    expect(error).toBeInstanceOf(LedgerHttpError)
    expect(error).toMatchObject({ status: 404, code: 'not-found' })
  })

  it('watches an entity: it reads again after each change and after each join', async () => {
    const { ledger, client } = setup()
    ledger.presenter(Account, 'a1', { balance: 10 })
    const states: Array<EntityState<{ balance: number }>> = []
    const watch = client.watch(Account, 'a1', (state) => states.push(state))
    expect(states).toHaveLength(0)
    await flush()
    expect(watch.state).toMatchObject({ status: 'loaded', value: { version: '0', data: { balance: 10 } } })

    ledger.presenter(Account, 'a1', { balance: 15 })
    await flush()
    expect(watch.state.value?.data).toEqual({ balance: 15 })
    expect(watch.state.value?.version).toBe('1')

    const reads = states.length
    ledger.topics.rejoin()
    await flush()
    expect(states.length).toBe(reads + 1)

    watch.stop()
    expect(ledger.topics.subscribers(entityTopic('points-a1'))).toBe(0)
    ledger.presenter(Account, 'a1', { balance: 20 })
    await flush()
    expect(watch.state.value?.data).toEqual({ balance: 15 })
  })

  it('does not read again for a change it has', async () => {
    const { ledger, client } = setup()
    ledger.presenter(Account, 'a1', { balance: 10 })
    let reads = 0
    const counting = new LedgerClient(ledger.clientOptions({ fetch: (request) => ((reads += 1), ledger.fetch(request)) }))
    const watch = counting.watch(Account, 'a1', () => undefined)
    await flush()
    const after = reads
    ledger.topics.publish(entityTopic('points-a1'), { data: { type: 'ledger-entity-changes', id: 'points-a1', attributes: { version: '0' } } })
    await flush()
    expect(reads).toBe(after)
    watch.stop()
    void client
  })

  it('keeps the value and gives the error of a failed read', async () => {
    const { ledger } = setup()
    ledger.presenter(Account, 'a1', { balance: 10 })
    let fails = false
    const client = new LedgerClient(
      ledger.clientOptions({ fetch: (request) => (fails ? Promise.resolve(new Response(null, { status: 503 })) : ledger.fetch(request)) }),
    )
    const watch = client.watch(Account, 'a1', () => undefined)
    await flush()
    expect(watch.state).toMatchObject({ status: 'loaded', value: { data: { balance: 10 } } })
    fails = true
    ledger.presenter(Account, 'a1', { balance: 15 })
    await flush()
    expect(watch.state.status).toBe('error')
    expect(watch.state.error).toBeInstanceOf(LedgerHttpError)
    expect(watch.state.value?.data).toEqual({ balance: 10 })
    watch.stop()
  })
})

describe('dovetailTopics', () => {
  it('reads the connection at each subscribe, and reads the state one time with no connection', async () => {
    const ledger = new FakeLedger()
    ledger.command('points.debit', (run) => {
      queueMicrotask(() => ledger.finish(run.clientId, { status: 'accepted' }))
      return { status: 'pending' }
    })
    let connection: Parameters<typeof dovetailTopics>[0] | undefined = undefined
    const topics = dovetailTopics(() => (typeof connection === 'function' ? connection() : connection))
    const client = new LedgerClient(ledger.clientOptions({ topics, waitMs: 1_000 }))
    // No connection yet: the client reads the result after the subscribe.
    expect((await client.run(Debit, { debitId: 'd1', points: 1 }, { points_account: 'a1' })).status).toBe('accepted')

    const calls: string[] = []
    connection = {
      retain: (room) => (calls.push(`retain ${room}`), () => calls.push(`release ${room}`)),
      onJoin: (room, listener) => (queueMicrotask(listener), () => calls.push(`stop join ${room}`)),
      onFeed: (room) => () => calls.push(`stop feed ${room}`),
    }
    ledger.presenter(Account, 'a1', { balance: 1 })
    const watch = client.watch(Account, 'a1', () => undefined)
    await flush()
    expect(watch.state.status).toBe('loaded')
    watch.stop()
    expect(calls).toEqual(['retain ledger.entity.points-a1', 'stop feed ledger.entity.points-a1', 'stop join ledger.entity.points-a1', 'release ledger.entity.points-a1'])
  })
})
