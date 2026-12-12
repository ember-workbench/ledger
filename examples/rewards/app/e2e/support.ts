// The servers and the browser of the end-to-end tests.
import { type ChildProcess, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { type Browser, chromium, type Page } from 'playwright'
import { preview, type PreviewServer } from 'vite'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const nodeDir = fileURLToPath(new URL('../../node', import.meta.url))

/** Serves the built app (dist) on a free port. */
export async function serveApp(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: PreviewServer = await preview({ root: appDir, logLevel: 'warn', preview: { port: 0, host: '127.0.0.1' } })
  const url = server.resolvedUrls?.local[0]
  if (!url) throw new Error('The preview server has no URL. Run `pnpm build` first.')
  return { url, close: () => server.close() }
}

/** Starts the Node demo server (../../node) on `port`, and waits until it answers. */
export async function startNodeServer(port: number): Promise<{ stop: () => void }> {
  const child: ChildProcess = spawn('npx', ['tsx', 'src/main.ts'], {
    cwd: nodeDir,
    env: { ...process.env, PORT: String(port) },
    stdio: 'pipe',
  })
  let output = ''
  child.stdout?.on('data', (chunk) => (output += chunk))
  child.stderr?.on('data', (chunk) => (output += chunk))
  await waitFor(`http://localhost:${port}/rewards/clock`, () => output)
  return { stop: () => child.kill() }
}

/** Waits until `url` answers 200. */
export async function waitFor(url: string, log: () => string = () => '', timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // Not yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`${url} did not answer in ${timeoutMs} ms\n${log()}`)
}

export async function launch(): Promise<Browser> {
  const executablePath = process.env['CHROMIUM_PATH']
  return chromium.launch(executablePath ? { executablePath } : {})
}

/** A new page that fails the test on an error of the page. */
export async function newPage(browser: Browser): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text())
  })
  return { page, errors }
}

/** The text of an element as the page shows it: a table cell is a word. */
export const text = async (page: Page, selector: string): Promise<string> => (await page.innerText(selector)).replace(/\s+/g, ' ').trim()
