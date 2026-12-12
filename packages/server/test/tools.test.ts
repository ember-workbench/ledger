import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { main } from '../src/cli.js'
import { ConfigurationError, MemoryStore, type Runtime } from '../src/index.js'
import { Tools } from '../src/tools.js'
import { accountRuntime } from './support/account.js'

describe('the tools of the CLI', () => {
  let runtime: Runtime
  let lines: string[]
  let tools: Tools

  beforeEach(async () => {
    runtime = accountRuntime(new MemoryStore())
    lines = []
    tools = new Tools(runtime, (line) => lines.push(line))
    expect((await runtime.sendCommand('account.open', { id: 'c1', data: { accountId: 'a1', customerId: 'x' } })).status).toBe('accepted')
    expect((await runtime.sendCommand('account.deposit', { id: 'c2', data: { accountId: 'a1', depositId: 'd1', amount: 10 } })).status).toBe('accepted')
  })

  it('prints the streams as a table', async () => {
    expect(await tools.streams('account')).toBe(0)
    expect(lines[0]).toMatch(/^stream\s+version\s+last type\s+last time$/)
    expect(lines[1]).toMatch(/^account-a1\s+3\s+ledger.handled\s+\d{4}-/)
  })

  it('prints the messages and the replay as JSON lines', async () => {
    await tools.read('account-a1', { position: 2, limit: 1 })
    expect(JSON.parse(lines[0]!)).toMatchObject({ type: 'Deposited', position: '2' })
    lines.length = 0
    await tools.replay('account-a1')
    expect(lines.map((line) => JSON.parse(line).entity.balance)).toEqual([0, 0, 10, 10])
  })

  it('counts the entities of a snapshot drop', async () => {
    await tools.dropSnapshots('account')
    expect(lines).toEqual(['ledger: dropped the snapshots of 0 entities'])
  })

  it('rebuilds and rewinds a view by name', async () => {
    await tools.rebuild('account_activity')
    await tools.rewind('account_activity')
    expect(lines).toEqual([
      'ledger: 1 event applied to account_activity',
      'ledger: the consumers named account_activity start again from the first message',
    ])
    await expect(tools.rewind('nothing')).rejects.toThrow(ConfigurationError)
  })

  it('writes the contract', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'ledger-tools-')), 'contract.json')
    await tools.contract(path)
    expect(lines).toEqual([`ledger: wrote ${path}`])
    expect(JSON.parse(readFileSync(path, 'utf8')).commands.length).toBeGreaterThan(0)
  })

  it('runs the store suite', async () => {
    expect(await tools.conformance()).toBe(0)
    expect(lines.at(-1)).toMatch(/^ledger: \d+ passed, 0 failed, \d+ skipped$/)
  })

  it('gives 1 when a case of the store suite fails', async () => {
    class BrokenStore extends MemoryStore {
      override async streamVersion(): Promise<number | null> {
        return 99
      }
    }
    const broken = new Tools(accountRuntime(new BrokenStore()), (line) => lines.push(line))
    expect(await broken.conformance()).toBe(1)
    expect(lines.some((line) => line.startsWith('FAIL '))).toBe(true)
  })
})

describe('ledger-ts', () => {
  const module = join(import.meta.dirname, 'support', 'cli-runtime.ts')

  async function cli(...argv: string[]) {
    const lines: string[] = []
    const status = await main(argv, (line) => lines.push(line))
    return { status, lines }
  }

  it('prints the usage with no command', async () => {
    const { status, lines } = await cli()
    expect(status).toBe(1)
    expect(lines[0]).toMatch(/^Usage: ledger-ts/)
  })

  it('reads the runtime of a module', async () => {
    expect((await cli('streams', module, 'account')).lines[1]).toMatch(/^account-a1\s+3/)
    const read = await cli('read', module, 'account-a1', '--position', '2')
    expect(read.lines.map((line) => JSON.parse(line).type)).toEqual(['Deposited', 'ledger.handled'])
    const host = await cli('host', module, '--once')
    expect(host.status).toBe(0)
  })

  it('asks for --yes before the store suite', async () => {
    const { status, lines } = await cli('conformance', module)
    expect(status).toBe(1)
    expect(lines[0]).toContain('--yes')
  })

  it('refuses a module with no runtime', async () => {
    await expect(cli('streams', join(import.meta.dirname, 'support', 'suites.ts'), 'account')).rejects.toThrow(/does not export a Runtime/)
  })
})
