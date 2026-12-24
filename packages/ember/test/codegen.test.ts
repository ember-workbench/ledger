import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { contract, MemoryStore, Runtime } from '../../server/src/index.js'
import { pointsHandler, pointsPresenter } from '../../server/test/support/points.js'
import { generateTypes, type LedgerContract, pascalName } from '../src/codegen/index.js'

const generatedFile = fileURLToPath(new URL('./generated/points.ts', import.meta.url))

/** The contract of the points domain of the server tests, from the Node runtime itself. */
const pointsContract = () =>
  contract(new Runtime({ messageStore: new MemoryStore(), handlers: [pointsHandler], presenters: [pointsPresenter] })) as unknown as LedgerContract

const generate = () => generateTypes(pointsContract(), { importFrom: '../../src/client/index.js', source: 'points-contract.json' })

describe('generateTypes', () => {
  it('writes the file in test/generated, which tsc checks', () => {
    // Set LEDGER_UPDATE=1 to write the file again after a change to the generator.
    if (process.env['LEDGER_UPDATE'] === '1') writeFileSync(generatedFile, generate())
    expect(generate()).toBe(readFileSync(generatedFile, 'utf8'))
  })

  it('leaves the entity ID out of the arguments when it comes from the context', () => {
    const source = generate()
    expect(source).toContain(
      'export const PointsCredit = commandRef<{\n  creditId: string\n  points: number\n}, { points_account: string }, "duplicate_reference" | "not_open">("points.credit")',
    )
    expect(source).toContain('export const PointsOpen = commandRef<{\n  accountId: string\n  owner: string\n}, Record<string, string>, never>("points.open")')
    expect(source).toContain('export const PointsAccount = presenterRef<{\n  balance?: number\n  status?: string\n}>("points_account", "points")')
    expect(source).toContain('  "points.debited": PointsDebitedData')
  })

  it('names the types in Pascal case, and renames a name that is taken', () => {
    expect(pascalName('points.credit_rejected')).toBe('PointsCreditRejected')
    const source = generateTypes({
      format: 1,
      commands: [{ type: 'wallet', category: 'w', idField: 'id', mode: 'direct', fields: [], rejections: [] }],
      events: [],
      presenters: [{ name: 'wallet', category: 'w', fields: [] }],
    })
    expect(source).toContain('export const Wallet = commandRef')
    expect(source).toContain('export const WalletPresenter = presenterRef')
  })

  it('writes valid names that are different', () => {
    const command = (type: string) => ({ type, category: 'w', idField: 'id', mode: 'direct' as const, fields: [], rejections: [] })
    const source = generateTypes({
      format: 1,
      commands: ['wallet.open', 'wallet_open', 'wallet-open', 'walletOpen', '2fa.enable'].map(command),
      events: [{ type: '2fa.enabled', schemaVersion: 1, fields: [] }],
      presenters: [],
    })
    const names = [...source.matchAll(/^export (?:const|interface) (\S+)/gm)].map((match) => match[1])
    expect(names).toEqual(['_2faEnabledData', 'LedgerEvents', 'WalletOpen', 'WalletOpenCommand', 'WalletOpenCommand2', 'WalletOpenCommand3', '_2faEnable'])
  })

  it('refuses another contract format', () => {
    expect(() => generateTypes({ ...pointsContract(), format: 2 })).toThrow('format 2')
  })

  it('runs as a command', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-types-'))
    const input = join(dir, 'ledger-contract.json')
    writeFileSync(input, JSON.stringify(pointsContract()))
    const bin = fileURLToPath(new URL('../bin/ledger-ember-types.js', import.meta.url))
    execFileSync('pnpm', ['build'], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'ignore' })
    const output = execFileSync(process.execPath, [bin, input, '--import', '@ledger-ts/ember'], { encoding: 'utf8' })
    expect(output).toContain("import { commandRef, presenterRef } from '@ledger-ts/ember'")
    expect(output).toContain('// Written by ledger-ember-types from ledger-contract.json. Do not edit.')
  })
})
