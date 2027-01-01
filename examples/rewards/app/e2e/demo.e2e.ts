// The demo app in Chromium. The first tests use the Node server in the page. The last test uses
// the demo servers over HTTP: the Node server, which the test starts, and the Rails and Django
// servers when LEDGER_E2E_SERVERS names them and they run (README.md).
import type { Browser, Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launch, newPage, serveApp, startNodeServer, text, waitFor } from './support.js'

let app: Awaited<ReturnType<typeof serveApp>>
let browser: Browser

beforeAll(async () => {
  app = await serveApp()
  browser = await launch()
})

afterAll(async () => {
  await browser?.close()
  await app?.close()
})

const runs = async (page: Page): Promise<number> => Number((await page.getAttribute('[data-test-result]', 'data-test-runs')) ?? 0)

/** Clicks, then waits until the page has the result of one more command. */
async function run(page: Page, selector: string): Promise<string> {
  const before = await runs(page)
  await page.click(selector)
  await page.waitForSelector(`[data-test-result][data-test-runs="${before + 1}"]`)
  return text(page, '[data-test-result] .status')
}

const waitForText = (page: Page, selector: string, expected: string) =>
  page.waitForFunction(
    ([css, value]) => ((document.querySelector(css!) as HTMLElement | null)?.innerText ?? '').replace(/\s+/g, ' ').includes(value!),
    [selector, expected],
  )

const open = (page: Page, path: string, server = 'page') => page.goto(`${app.url}#/${path}&server=${server}`)

/** Opens a page of the app with its link, and waits for its new component. */
async function go(page: Page, name: 'wallet' | 'checkout' | 'admin'): Promise<void> {
  await page.click(`nav a[href^="#/${name}"]`)
  await page.waitForSelector(`#${name}-title`)
}

/** Chooses the user, and waits for the new pages. */
async function become(page: Page, user: string): Promise<void> {
  await page.selectOption('[data-test-user]', user)
  await page.waitForFunction((id) => location.hash.includes(`user=${id}`) && document.querySelector('[data-test-runs="0"]'), user)
}

describe('the demo, with the server in the page', () => {
  it('opens an account, earns with an async command, and replays a retry', async () => {
    const { page, errors } = await newPage(browser)
    await open(page, 'wallet?user=ada')
    expect(await text(page, '[data-test-account-id]')).toBe('ada+cafe')
    expect(await run(page, '[data-test-open]')).toBe('accepted')
    await waitForText(page, '[data-test-balance]', '0')

    await go(page, 'checkout')
    expect(await run(page, '[data-test-buy="Beans, 1 kg"]')).toBe('accepted')
    await waitForText(page, '[data-test-checkout-available]', '240')
    expect(await text(page, '[data-test-result]')).toContain('PointsEarned')

    // The same client ID: Scribe gives the first answer again (200), and nothing runs again.
    expect(await run(page, '[data-test-same-id]')).toBe('accepted')
    expect(await page.isVisible('[data-test-replayed]')).toBe(true)
    // A new client ID for the same order: the reservation of the reference stops a second earn.
    expect(await run(page, '[data-test-new-id]')).toBe('rejected: duplicate_reference')
    await waitForText(page, '[data-test-checkout-available]', '240')

    const requests = await page.$$eval('[data-test-request]', (rows) =>
      rows.map((row) => (row as HTMLElement).innerText.replace(/\s+/g, ' ').trim()),
    )
    expect(requests[0]).toMatch(/points\.earn 201 pending/)
    expect(requests[1]).toMatch(/points\.earn 200 pending \(replayed\)/)
    expect(requests[2]).toMatch(/points\.earn 201 pending/)
    expect(requests[3]).toMatch(/points\.open_account 201 accepted/)

    await go(page, 'wallet')
    await waitForText(page, '[data-test-statement]', 'earned +240')
    expect(errors).toEqual([])
  })

  it('holds points, then captures the hold', async () => {
    const { page, errors } = await newPage(browser)
    await open(page, 'checkout?user=ben')
    await go(page, 'wallet')
    expect(await run(page, '[data-test-open]')).toBe('accepted')
    await go(page, 'checkout')
    expect(await run(page, '[data-test-buy="Beans, 1 kg"]')).toBe('accepted')
    expect(await run(page, '[data-test-buy="Beans, 1 kg"]')).toBe('accepted')
    await waitForText(page, '[data-test-checkout-available]', '480')

    expect(await run(page, '[data-test-hold="Coffee"]')).toBe('accepted')
    await waitForText(page, '[data-test-checkout-available]', '30')
    await page.waitForSelector('[data-test-capture]')
    expect(await run(page, '[data-test-capture]')).toBe('accepted')
    await page.waitForSelector('[data-test-holds] [data-test-capture]', { state: 'detached' })

    // Not enough points: a rejection is a result, not an HTTP error.
    expect(await run(page, '[data-test-hold="Sandwich"]')).toBe('rejected: insufficient_points')

    await go(page, 'wallet')
    await waitForText(page, '[data-test-balance]', '30')
    await waitForText(page, '[data-test-statement]', 'redeemed -450')
    expect(errors).toEqual([])
  })

  it('lets the admin adjust, transfer, move the clock and inspect the stream', async () => {
    const { page, errors } = await newPage(browser)
    await open(page, 'wallet?user=ada')
    expect(await run(page, '[data-test-open]')).toBe('accepted')
    await become(page, 'ben')
    expect(await run(page, '[data-test-open]')).toBe('accepted')

    await become(page, 'admin')
    await go(page, 'admin')
    await page.waitForSelector('[data-test-accounts] tbody code')
    expect(await run(page, '[data-test-adjust] button')).toBe('accepted')
    await waitForText(page, '[data-test-balance]', '500')

    expect(await run(page, '[data-test-transfer] button')).toBe('accepted')
    await waitForText(page, '[data-test-accounts]', 'ben+cafe open 100')
    await waitForText(page, '[data-test-accounts]', 'ada+cafe open 400')

    // The inspector reads the stream of the account on the page.
    await page.click('.ledger-inspector__streams button')
    await waitForText(page, '.ledger-inspector__messages', 'PointsAdjusted')
    expect(await text(page, '.ledger-inspector__messages')).toContain('TransferSent')

    // 366 days later the lots have expired: the clock sends points.expire.
    await page.click('[data-test-advance-year]')
    await waitForText(page, '[data-test-advanced]', 'The clocks sent 2 commands.')
    await waitForText(page, '[data-test-accounts]', 'ada+cafe open 0')
    // The month of the expiry: earned 0, redeemed 0, expired 500, outstanding 0.
    await waitForText(page, '[data-test-liability]', ' 0 0 500 0')
    expect(errors).toEqual([])
  })

  it('shows points that expire: points that expire in 12 hours, then one day later', async () => {
    const { page, errors } = await newPage(browser)
    // The liability has one row for each month (UTC). On the last day of a month, one day later is
    // in the next row, so the page starts in the middle of a month.
    await page.clock.install({ time: new Date('2026-06-10T12:00:00Z') })
    await open(page, 'wallet?user=ada')
    expect(await run(page, '[data-test-open]')).toBe('accepted')

    await become(page, 'admin')
    await go(page, 'admin')
    await page.waitForSelector('[data-test-choose-account] option[value="ada+cafe"]', { state: 'attached' })
    await page.selectOption('[data-test-choose-account]', 'ada+cafe')
    expect(await run(page, '[data-test-expiry-example]')).toBe('accepted')
    await waitForText(page, '[data-test-balance]', '100')

    // One day later the lot has expired: the clock sends points.expire, and the balance is 0.
    await page.click('[data-test-advance-day]')
    await waitForText(page, '[data-test-advanced]', 'The time moved 1 day.')
    await page.waitForFunction(() => (document.querySelector('[data-test-balance]') as HTMLElement | null)?.innerText.trim() === '0')
    await waitForText(page, '[data-test-liability]', ' 100 0 100 0')

    await go(page, 'wallet')
    await become(page, 'ada')
    await waitForText(page, '[data-test-statement]', 'expired -100')
    expect(errors).toEqual([])
  })

  it('keeps the admin page and the inspector from a member', async () => {
    const { page, errors } = await newPage(browser)
    await open(page, 'admin?user=ada')
    await waitForText(page, 'main', 'This page is for the admin.')
    await waitForText(page, '.inspector', 'only the admin can use it')
    expect(errors).toEqual([])
  })
})

const remoteServers = (process.env['LEDGER_E2E_SERVERS'] ?? 'node').split(',').filter(Boolean)
const ORIGINS: Record<string, string> = { rails: 'http://localhost:3000', django: 'http://localhost:8000', node: 'http://localhost:4000' }

describe.each(remoteServers)('the demo, with the %s demo server', (server) => {
  let stop = () => {}

  beforeAll(async () => {
    const origin = ORIGINS[server]
    if (!origin) throw new Error(`No demo server is named ${server}`)
    if (server === 'node') stop = (await startNodeServer(4000)).stop
    else await waitFor(`${origin}/rewards/clock`)
  })

  afterAll(() => stop())

  it('runs commands over HTTP, polls the async result, and replays a retry', async () => {
    const { page, errors } = await newPage(browser)
    await open(page, 'wallet?user=ada', server)
    await page.waitForSelector('[data-test-open], [data-test-balance]')
    if (await page.isVisible('[data-test-open]')) expect(await run(page, '[data-test-open]')).toBe('accepted')
    await page.waitForSelector('[data-test-balance]')

    await go(page, 'checkout')
    await page.waitForSelector('[data-test-checkout-available]')
    const before = Number(await text(page, '[data-test-checkout-available]'))
    // The server has no topics: the client polls the result of the async command.
    expect(await run(page, '[data-test-buy="Coffee"]')).toBe('accepted')
    await waitForText(page, '[data-test-checkout-available]', String(before + 45))
    expect(await run(page, '[data-test-same-id]')).toBe('accepted')
    expect(await page.isVisible('[data-test-replayed]')).toBe(true)
    expect(await run(page, '[data-test-new-id]')).toBe('rejected: duplicate_reference')
    await waitForText(page, '[data-test-checkout-available]', String(before + 45))
    expect(errors).toEqual([])
  })
})
