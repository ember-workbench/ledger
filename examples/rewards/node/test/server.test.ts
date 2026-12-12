// The HTTP routes of the demo server. The Rails and Django demos have the same tests.
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { DemoServer } from '../src/server.js'

const START = '2026-03-01T10:00:00.000Z'
const ACCOUNT = 'm1+gold'

describe('the demo server', () => {
  let demo: DemoServer

  beforeEach(() => {
    demo = new DemoServer({ now: () => new Date(START) })
  })

  async function run(user: string | null, command: string, args: object = {}, context: object = { points_account: ACCOUNT }) {
    const clientId = randomUUID()
    const headers: Record<string, string> = { 'content-type': 'application/vnd.api+json', 'x-command-client-id': clientId }
    if (user) headers['x-demo-user'] = user
    const body = { data: { type: 'command-runs', attributes: { command, arguments: args, context } } }
    const response = await demo.fetch(
      new Request('http://demo/scribe/command-runs', { method: 'POST', headers, body: JSON.stringify(body) }),
    )
    const document = (await response.json()) as any
    return { status: response.status, result: document?.data?.attributes?.result, clientId }
  }

  async function get(user: string | null, path: string) {
    const headers: Record<string, string> = user ? { 'x-demo-user': user } : {}
    const response = await demo.fetch(new Request(`http://demo${path}`, { headers }))
    return { status: response.status, body: (await response.json()) as any, headers: response.headers }
  }

  async function post(user: string, path: string, body: object) {
    const headers = { 'content-type': 'application/json', 'x-demo-user': user }
    const response = await demo.fetch(new Request(`http://demo${path}`, { method: 'POST', headers, body: JSON.stringify(body) }))
    return { status: response.status, body: (await response.json()) as any }
  }

  async function openAndEarn(points = 100, expiryTime = '2026-04-01T00:00:00Z') {
    await run('m1', 'points.open_account')
    const earn = await run('m1', 'points.earn', { reference: 'o1', points, source: 'purchase', expiryTime })
    await demo.settle()
    return earn
  }

  it('answers 201 with the result of a direct command', async () => {
    const { status, result, clientId } = await run('m1', 'points.open_account')
    expect(status).toBe(201)
    expect(result).toMatchObject({ status: 'accepted', topic: `ledger.command.${clientId}`, location: `/ledger/commands/${clientId}` })
    expect(result.events.map((event: any) => event.type)).toEqual(['AccountOpened'])
  })

  it('answers pending for an async command, and the host finishes it', async () => {
    await run('m1', 'points.open_account')
    const earn = await run('m1', 'points.earn', { reference: 'o1', points: 100, source: 'purchase', expiryTime: '2026-04-01T00:00:00Z' })
    expect(earn.status).toBe(201)
    expect(earn.result.status).toBe('pending')
    expect((await get('m1', `/ledger/commands/${earn.clientId}`)).body.status).toBe('pending')

    await demo.settle()
    const done = await get('m1', `/ledger/commands/${earn.clientId}`)
    expect(done.body.status).toBe('accepted')
    expect(done.body.events.map((event: any) => event.type)).toEqual(['PointsEarned'])
  })

  it('serves the presenter and the views to the member and to the admin', async () => {
    await openAndEarn()
    const wallet = await get('m1', `/ledger/presenters/points_account/${ACCOUNT}`)
    expect(wallet.status).toBe(200)
    expect(wallet.body.data).toMatchObject({ status: 'open', balance: 100, available: 100, pending: 0 })
    expect((await get('m2', `/ledger/presenters/points_account/${ACCOUNT}`)).status).toBe(403)

    const balances = await get('m1', `/rewards/views/rewards_balances/${ACCOUNT}`)
    expect(balances.body.data).toMatchObject({ exists: true, status: 'open', balance: 100 })
    const statement = await get('m1', `/rewards/views/rewards_statement/${ACCOUNT}`)
    expect(statement.body.data.rows).toMatchObject([{ kind: 'earned', points: 100, reference: 'o1', balance: 100, time: START }])
    expect((await get('m2', `/rewards/views/rewards_statement/${ACCOUNT}`)).status).toBe(403)
    expect((await get('m1', '/rewards/views/rewards_liability/gold')).status).toBe(403)
    expect((await get('admin', '/rewards/views/rewards_liability/gold')).body.data.months).toEqual([
      { month: '2026-03', earned: 100, redeemed: 0, expired: 0, outstanding: 100 },
    ])
    expect((await get('admin', '/rewards/views/nothing/x')).status).toBe(404)
    expect((await get('admin', '/rewards/accounts')).body.data).toMatchObject([{ accountId: ACCOUNT, balance: 100 }])
    expect((await get('m1', '/rewards/accounts')).status).toBe(403)
  })

  it('refuses a command on the account of another member, an admin command and an internal command', async () => {
    await openAndEarn()
    expect((await run('m2', 'points.redeem', { redemptionId: 'r1', points: 10 })).status).toBe(403)
    expect((await run(null, 'points.redeem', { redemptionId: 'r1', points: 10 })).status).toBe(403)
    expect(
      (await run('m1', 'points.adjust', { adjustmentId: 'j1', points: 5, reasonCode: 'goodwill', expiryTime: '2026-05-01T00:00:00Z' }))
        .status,
    ).toBe(403)
    expect((await run('admin', 'points.expire')).status).toBe(403)
    expect(
      (await run('admin', 'points.adjust', { adjustmentId: 'j1', points: 5, reasonCode: 'goodwill', expiryTime: '2026-05-01T00:00:00Z' }))
        .result.status,
    ).toBe('accepted')
    expect((await run('m1', 'points.redeem', { redemptionId: 'r1', points: 10 })).result.status).toBe('accepted')
  })

  it('moves the time of the demo, and the expiry clock expires the points', async () => {
    await openAndEarn(100, '2026-03-10T00:00:00Z')
    expect((await post('m1', '/rewards/clock', { days: 10 })).status).toBe(403)
    expect((await post('admin', '/rewards/clock', { days: -1 })).status).toBe(400)
    const moved = await post('admin', '/rewards/clock', { days: 10 })
    expect(moved.body.data).toEqual({ now: '2026-03-11T10:00:00.000Z', sent: 1 })
    expect((await get('m1', '/rewards/clock')).body.data.now).toBe('2026-03-11T10:00:00.000Z')
    expect((await get('m1', `/rewards/views/rewards_balances/${ACCOUNT}`)).body.data.balance).toBe(0)
    const rows = (await get('m1', `/rewards/views/rewards_statement/${ACCOUNT}`)).body.data.rows
    expect(rows.map((row: any) => [row.kind, row.points, row.time])).toEqual([
      ['earned', 100, START],
      ['expired', -100, '2026-03-11T10:00:00.000Z'],
    ])
  })

  it('answers the CORS preflight, and each answer has the CORS headers', async () => {
    const preflight = await demo.fetch(new Request('http://demo/scribe/command-runs', { method: 'OPTIONS' }))
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-demo-user')
    expect((await get('m1', '/rewards/clock')).headers.get('access-control-allow-origin')).toBe('*')
  })

  it('lists the commands that a user can send in the Scribe catalog', async () => {
    const { body } = await get('m1', '/scribe/commands')
    const ids = body.data.map((command: any) => command.id)
    expect(ids).toContain('points.redeem')
    const redeem = body.data.find((command: any) => command.id === 'points.redeem').attributes
    expect(redeem.needs).toEqual(['points_account'])
    expect(Object.keys(redeem.arguments.properties).sort()).toEqual(['points', 'redemptionId'])
    expect(ids).not.toContain('points.adjust')
    expect(ids).not.toContain('points.expire')
    const admin = (await get('admin', '/scribe/commands')).body.data.map((command: any) => command.id)
    expect(admin).toContain('points.adjust')
    expect(admin).not.toContain('points.send_transfer')
  })

  it('checks the account of a run when the context has no account', async () => {
    expect((await run('m1', 'points.redeem', { redemptionId: 'r1', points: 10 }, {})).status).toBe(422)
  })
})
