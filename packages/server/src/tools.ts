import { writeFile } from 'node:fs/promises'
import { StoreRunner } from './conformance/index.js'
import { contract } from './contract.js'
import { Host } from './host.js'
import { Inspector } from './inspector.js'
import type { Runtime } from './runtime.js'

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/**
 * The commands of the CLI, for a runtime. `npx ledger-ts` uses them. Each method writes lines to
 * `out` and gives the exit status: 0, or 1 when a step failed.
 *
 *   await new Tools(runtime).streams('account')
 */
export class Tools {
  readonly inspector: Inspector

  constructor(
    readonly runtime: Runtime,
    readonly out: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
  ) {
    this.inspector = new Inspector(runtime)
  }

  /** A table of the streams of a category: name, version, the type and time of the last message. */
  async streams(category: string): Promise<number> {
    const rows = (await this.inspector.streams(category)).map((row) => [row.streamName, row.version, row.type, row.time ?? ''])
    this.#table(['stream', 'version', 'last type', 'last time'], rows)
    return 0
  }

  /** The messages of a stream, or of a category, as one JSON object on each line. */
  async read(name: string, options: { position?: number | null; limit?: number } = {}): Promise<number> {
    for (const message of await this.inspector.read(name, options)) this.out(JSON.stringify(message))
    return 0
  }

  /** The entity after each message of a stream, as one JSON object on each line. */
  async replay(stream: string): Promise<number> {
    for (const row of await this.inspector.replay(stream)) this.out(JSON.stringify(row))
    return 0
  }

  async dropSnapshots(category: string, id?: string | null): Promise<number> {
    const count = await this.inspector.dropSnapshots(category, id)
    this.out(`ledger: dropped the snapshots of ${plural(count, 'entity', 'entities')}`)
    return 0
  }

  async rebuild(view: string): Promise<number> {
    const count = await this.runtime.rebuildView(view)
    this.out(`ledger: ${plural(count, 'event', 'events')} applied to ${view}`)
    return 0
  }

  /**
   * Moves the consumers with the name back to the start: each member of a group, or one member when
   * the host is that member. Stop the hosts first: a host that runs keeps its position in memory,
   * and writes it again.
   */
  async rewind(name: string, host: Host = new Host(this.runtime)): Promise<number> {
    await host.rewind(name)
    const { groupMember, groupSize } = host.consumers[0]![0]
    const only = (groupSize ?? 1) > 1 ? ` (only member ${groupMember ?? 0} of ${groupSize})` : ''
    this.out(`ledger: the consumers named ${name} start again from the first message${only}`)
    return 0
  }

  async contract(path: string): Promise<number> {
    await writeFile(path, `${JSON.stringify(contract(this.runtime), null, 2)}\n`, 'utf8')
    this.out(`ledger: wrote ${path}`)
    return 0
  }

  /** Runs the store conformance suite on the message store of the runtime. The suite writes streams in new categories (test<hex>), so use a test database. */
  async conformance(): Promise<number> {
    const runner = new StoreRunner(this.runtime.messageStore)
    const counts = { passed: 0, failed: 0, skipped: 0 }
    for (const kase of runner.cases()) {
      if (!runner.supported(kase)) {
        this.out(`skip ${kase.name} (the store does not have ${(kase.capabilities ?? []).join(', ')})`)
        counts.skipped += 1
        continue
      }
      try {
        await runner.run(kase)
        this.out(`ok   ${kase.name}`)
        counts.passed += 1
      } catch (error) {
        this.out(`FAIL ${kase.name}: ${error instanceof Error ? error.message : String(error)}`)
        counts.failed += 1
      }
    }
    this.out(`ledger: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`)
    return counts.failed === 0 ? 0 : 1
  }

  #table(headers: string[], rows: string[][]): void {
    const all = [headers, ...rows]
    const widths = headers.map((_, index) => Math.max(...all.map((row) => row[index]!.length)))
    for (const row of all) this.out(row.map((cell, index) => cell.padEnd(widths[index]!)).join('  ').trimEnd())
  }
}
