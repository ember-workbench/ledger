import { describe, expect, it } from 'vitest'
import { presenterRef } from '../src/client/index.js'
import { type FakeAnswer, FakeLedger, type FakeRun } from '../src/test-support/index.js'

const Account = presenterRef<{ balance: number }>('points_account', 'points')

const get = async (ledger: FakeLedger, path: string, init: RequestInit = {}) => {
  const response = await ledger.fetch(new Request(`http://localhost${path}`, init))
  return { status: response.status, type: response.headers.get('content-type'), body: await response.json() }
}

const post = (ledger: FakeLedger, attributes: object, clientId?: string, path = '/scribe/command-runs') =>
  get(ledger, path, {
    method: 'POST',
    headers: clientId === undefined ? {} : { 'x-command-client-id': clientId },
    body: JSON.stringify({ data: { attributes } }),
  })

const notFound = { status: 404, body: { errors: [{ status: '404', code: 'not-found', title: 'Not found' }] } }

describe('FakeLedger', () => {
  it('answers 404 for each route and value that it does not have', async () => {
    const ledger = new FakeLedger().presenter(Account, 'a1', { balance: 1 }).command('points.open', { status: 'accepted' })
    await post(ledger, { command: 'points.open' }, 'c1')
    for (const path of [
      '/other/commands/c1',
      '/ledger',
      '/ledger/commands',
      '/ledger/commands/c2',
      '/ledger/commands/c1/more',
      '/ledger/presenters/points_account',
      '/ledger/presenters/points_account/a2',
      '/ledger/presenters/other/a1',
      '/ledger/presenters/points_account/a1/more',
      '/ledger/inspect/streams/points-a1',
      '/scribe/command-runs',
    ])
      expect(await get(ledger, path), path).toMatchObject(notFound)
    expect(await get(ledger, '/ledger/commands/c1', { method: 'DELETE' })).toMatchObject(notFound)
    expect(await post(ledger, { command: 'points.open' }, 'c3', '/ledger/command-runs')).toMatchObject(notFound)
  })

  it('answers on the mount paths of its options, with decoded path parts', async () => {
    const ledger = new FakeLedger({ scribeUrl: '/api/scribe/', ledgerUrl: '/api/ledger/' })
      .presenter(Account, 'a/1', { balance: 1 })
      .presenter(Account, 'a/1', { balance: 2 })
      .command('points.open', { status: 'accepted' })
    expect(await get(ledger, '/api/ledger/presenters/points_account/a%2F1')).toEqual({
      status: 200,
      type: 'application/vnd.api+json',
      body: { name: 'points_account', id: 'a/1', streamName: 'points-a/1', version: '1', data: { balance: 2 } },
    })
    const run = await post(ledger, { command: 'points.open' }, 'c1', '/api/scribe/command-runs')
    expect(run.body.data.attributes.result.location).toBe('/api/ledger/commands/c1')
    expect(await get(ledger, '/api/ledger/commands/c1')).toMatchObject({ status: 200, body: run.body.data.attributes.result })
  })

  it('answers a run with the whole result, and keeps the run', async () => {
    const seen: FakeRun[] = []
    const ledger = new FakeLedger().command('points.open', (run) => {
      seen.push({ ...run })
      return { status: 'accepted', events: [{ type: 'points.opened', data: { owner: 'x' }, streamName: 'points-a1' }, { type: 'points.done' }] }
    })
    const run = await post(ledger, { command: 'points.open', arguments: { a: 1 }, context: { b: '2' } }, 'c1')
    const result = {
      commandId: 'c1',
      status: 'accepted',
      reason: null,
      replayed: false,
      events: [
        { id: 'c1-0', type: 'points.opened', streamName: 'points-a1', position: '0', globalPosition: '1', data: { owner: 'x' } },
        { id: 'c1-1', type: 'points.done', streamName: 'fake-1', position: '1', globalPosition: '2', data: {} },
      ],
    }
    expect(run).toEqual({
      status: 201,
      type: 'application/vnd.api+json',
      body: {
        data: {
          type: 'command-runs',
          id: 'c1',
          attributes: {
            command: 'points.open',
            arguments: { a: 1 },
            context: { b: '2' },
            status: 'done',
            result: { ...result, topic: 'ledger.command.c1', location: '/ledger/commands/c1' },
          },
        },
      },
    })
    expect(seen).toEqual([{ clientId: 'c1', command: 'points.open', arguments: { a: 1 }, context: { b: '2' }, result: null }])
    expect(ledger.runs).toEqual([{ ...seen[0], result }])
    // The same client ID gets the first answer again, with 200. The fake runs nothing.
    expect(await post(ledger, { command: 'points.open', arguments: { a: 1 }, context: { b: '2' } }, 'c1')).toEqual({ ...run, status: 200 })
    expect(seen).toHaveLength(1)
  })

  it('answers a run with no arguments, no context and no client ID', async () => {
    const ledger = new FakeLedger().command('points.open', { status: 'unfinished' })
    expect((await post(ledger, { command: 'points.open' })).body.data).toMatchObject({ id: '', attributes: { arguments: {}, context: {} } })
    expect(ledger.runs[0]).toMatchObject({ clientId: '', result: { status: 'unfinished', reason: null, events: [] } })
  })

  it('answers the errors of a run, and keeps no run', async () => {
    const answers: Record<string, FakeAnswer> = {
      short: { error: { status: 403, code: 'forbidden' } },
      long: { error: { status: 422, code: 'invalid', title: 'Invalid', detail: 'points is a number' } },
    }
    const ledger = new FakeLedger()
    for (const [type, answer] of Object.entries(answers)) ledger.command(type, answer)
    expect(await post(ledger, { command: 'short' }, 'c1')).toMatchObject({
      status: 403,
      body: { errors: [{ status: '403', code: 'forbidden', title: 'forbidden' }] },
    })
    expect((await post(ledger, { command: 'long' }, 'c1')).body).toEqual({
      errors: [{ status: '422', code: 'invalid', title: 'Invalid', detail: 'points is a number' }],
    })
    expect(await post(ledger, { command: 'other' }, 'c1')).toMatchObject({
      status: 404,
      body: { errors: [{ title: 'The fake has no answer for other' }] },
    })
    expect(ledger.runs).toEqual([])
    expect(() => ledger.finish('c1', { status: 'pending' })).toThrow('accepted or a rejected')
    expect(() => ledger.finish('c1', answers['short']!)).toThrow('accepted or a rejected')
  })
})
