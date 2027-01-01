import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { main } from '../src/cli.js'
import { ConfigurationError, Consumer, groupMember, MemoryStore, type Runtime } from '../src/index.js'
import { Tools } from '../src/tools.js'
import { accountRuntime } from './support/account.js'
import { runtime as cliRuntime } from './support/cli-runtime.js'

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

  it('drops the snapshots, and counts the entities that had one', async () => {
    // The account keeps a snapshot after each 10 messages.
    for (let n = 2; n <= 10; n++) {
      const data = { accountId: 'a1', depositId: `d${n}`, amount: 10 }
      expect((await runtime.sendCommand('account.deposit', { id: `s${n}`, data })).status).toBe('accepted')
    }
    const last = async () => (await runtime.messageStore.lastMessage('account:snapshot-a1'))?.type
    expect(await last()).toBe('ledger.snapshot')
    await tools.dropSnapshots('account')
    expect(await last()).toBe('ledger.snapshot_dropped')
    await tools.dropSnapshots('account')
    expect(lines).toEqual(['ledger: dropped the snapshots of 1 entity', 'ledger: dropped the snapshots of 0 entities'])
  })

  it('rebuilds and rewinds a view by name', async () => {
    const consumer = () => new Consumer({ messageStore: runtime.messageStore, category: 'account', name: 'account_activity' })
    await tools.rebuild('account_activity')
    await consumer().seek(7)
    await tools.rewind('account_activity')
    expect(await consumer().position()).toBe(1)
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

  it('runs each command', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'ledger-cli-')), 'contract.json')
    expect(await cli('contract', module, '--output', path)).toEqual({ status: 0, lines: [`ledger: wrote ${path}`] })
    expect((await cli('replay', module, 'account-a1')).lines.length).toBeGreaterThanOrEqual(4)
    expect((await cli('read', module, 'account-a1', '--position', '1', '--limit', '2')).lines).toHaveLength(2)
    expect((await cli('rebuild', module, 'account_activity')).lines).toEqual(['ledger: 1 event applied to account_activity'])
    expect((await cli('rewind', module, 'account_activity')).lines[0]).toContain('named account_activity start again')
    const dropped = ['ledger: dropped the snapshots of 0 entities']
    expect((await cli('snapshots-drop', module, 'account')).lines).toEqual(dropped)
    expect((await cli('snapshots-drop', module, 'account', 'a1')).lines).toEqual(dropped)
    expect((await cli('conformance', module, '--yes')).status).toBe(0)
    const empty = join(import.meta.dirname, 'support', 'cli-empty.ts')
    expect(await cli('host', empty, '--once')).toEqual({ status: 0, lines: ['No messages'] })
    const member = await cli('host', module, '--once', '--name', 'group', '--group-member', '0', '--group-size', '1')
    expect(member.lines).toEqual([expect.stringMatching(/(^|, )skipped: \d+$/)])
    expect(await cliRuntime.messageStore.lastMessage('account:command+position-group')).not.toBeNull()
  })

  it('gives the options of a command to the tools', async () => {
    const contract = vi.spyOn(Tools.prototype, 'contract').mockResolvedValue(0)
    const drop = vi.spyOn(Tools.prototype, 'dropSnapshots').mockResolvedValue(0)
    await cli('contract', module)
    await cli('snapshots-drop', module, 'account', 'a1')
    await cli('snapshots-drop', module, 'account')
    expect(contract).toHaveBeenCalledWith('ledger-contract.json')
    expect(drop.mock.calls).toEqual([
      ['account', 'a1'],
      ['account', null],
    ])
    vi.restoreAllMocks()
    const member = groupMember('account:command-a1', 2)
    const lines = async (of: number) => (await cli('host', module, '--once', '--name', `two-${of}`, '--group-member', String(of), '--group-size', '2')).lines[0]
    expect(await lines(member)).toMatch(/skipped: \d+$/)
    expect(await lines(1 - member)).not.toContain('skipped')
  })

  it('stops the host on a signal', async () => {
    const before = process.listeners('SIGTERM')
    const running = cli('host', module, '--interval', '60000')
    await vi.waitFor(() => expect(process.listeners('SIGTERM').length).toBeGreaterThan(before.length))
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const added = process.listeners(signal).at(-1) as () => void
      process.off(signal, added)
      added()
    }
    expect(await running).toEqual({ status: 0, lines: [] })
  })

  it('refuses what is not a command, an argument or a number', async () => {
    for (const name of ['nothing', 'constructor', '__proto__']) {
      const { status, lines } = await cli(name, module)
      expect([status, lines[0]?.slice(0, 16)]).toEqual([1, 'Usage: ledger-ts'])
    }
    expect((await cli('--help')).status).toBe(0)
    expect((await cli('streams')).status).toBe(1)
    await expect(cli('streams', module)).rejects.toThrow('Give the category')
    await expect(cli('read', module)).rejects.toThrow('Give the stream or category')
    await expect(cli('replay', module)).rejects.toThrow('Give the stream')
    await expect(cli('rebuild', module)).rejects.toThrow('Give the view')
    await expect(cli('rewind', module)).rejects.toThrow('Give the name')
    await expect(cli('snapshots-drop', module)).rejects.toThrow('Give the category')
    await expect(cli('read', module, 'account-a1', '--limit', 'x')).rejects.toThrow('Not a whole number: x')
    await expect(cli('host', module, '--once', '--group-size', '1.5')).rejects.toThrow('Not a whole number: 1.5')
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
