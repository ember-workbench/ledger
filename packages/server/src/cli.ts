/**
 * The command line of @ledger-ts/server. The module exports the runtime as `runtime` (or as the
 * default export): a Runtime, or a function that gives one.
 *
 *   npx ledger-ts host ./dist/ledger.js                  # the consumers and the clocks
 *   npx ledger-ts streams ./dist/ledger.js account       # the streams of a category
 *   npx ledger-ts read ./dist/ledger.js account-1        # the messages of a stream, as JSON lines
 *   npx ledger-ts replay ./dist/ledger.js account-1      # the entity after each message
 *   npx ledger-ts rebuild ./dist/ledger.js balances      # clears a view and applies each event again
 *   npx ledger-ts rewind ./dist/ledger.js balances       # moves a consumer back to the start
 *   npx ledger-ts snapshots-drop ./dist/ledger.js account [id]
 *   npx ledger-ts contract ./dist/ledger.js --output ledger-contract.json
 *   npx ledger-ts conformance ./dist/ledger.js --yes     # the store suite, on a test database
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Host } from './host.js'
import { Runtime } from './runtime.js'
import { Tools } from './tools.js'

export const USAGE = `Usage: ledger-ts <command> <module> [arguments]

Commands:
  host <module> [--name host] [--group-member n --group-size n] [--interval ms] [--once]
  streams <module> <category>
  read <module> <stream or category> [--position n] [--limit n]
  replay <module> <stream>
  rebuild <module> <view>
  rewind <module> <name> [--group-member n --group-size n]   Stop the hosts first.
  snapshots-drop <module> <category> [id]
  contract <module> [--output ledger-contract.json]
  conformance <module> --yes         Writes test streams: use a test database.`

/** Loads the runtime from a module: its `runtime` export, or its default export. */
export async function loadRuntime(specifier: string): Promise<Runtime> {
  const url = specifier.startsWith('.') || specifier.startsWith('/') ? pathToFileURL(resolve(specifier)).href : specifier
  const module = (await import(url)) as Record<string, unknown>
  let value = module['runtime'] ?? module['default']
  if (typeof value === 'function' && !(value instanceof Runtime)) value = await (value as () => unknown)()
  if (!(value instanceof Runtime)) throw new Error(`${specifier} does not export a Runtime as runtime or as the default export`)
  return value
}

const integer = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined
  const number = Number(value)
  if (!Number.isInteger(number)) throw new Error(`Not a whole number: ${value}`)
  return number
}

export async function main(argv: string[], out: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      'group-member': { type: 'string' },
      'group-size': { type: 'string' },
      interval: { type: 'string' },
      once: { type: 'boolean' },
      position: { type: 'string' },
      limit: { type: 'string' },
      output: { type: 'string' },
      yes: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, specifier, ...rest] = positionals
  if (values.help || !command || !specifier) {
    out(USAGE)
    return values.help ? 0 : 1
  }
  const runtime = await loadRuntime(specifier)
  const tools = new Tools(runtime, out)
  const argument = (index: number, label: string): string => {
    const value = rest[index]
    if (value === undefined) throw new Error(`Give the ${label}`)
    return value
  }
  switch (command) {
    case 'host':
      return host(runtime, values, out)
    case 'streams':
      return tools.streams(argument(0, 'category'))
    case 'read':
      return tools.read(argument(0, 'stream or category'), { position: integer(values.position) ?? null, limit: integer(values.limit) ?? 100 })
    case 'replay':
      return tools.replay(argument(0, 'stream'))
    case 'rebuild':
      return tools.rebuild(argument(0, 'view'))
    case 'rewind':
      return tools.rewind(argument(0, 'name'), new Host(runtime, rewindGroup(values)))
    case 'snapshots-drop':
      return tools.dropSnapshots(argument(0, 'category'), rest[1] ?? null)
    case 'contract':
      return tools.contract(values.output ?? 'ledger-contract.json')
    case 'conformance':
      if (!values.yes) {
        out('ledger: the suite writes streams in new test categories. Use a test database, and give --yes')
        return 1
      }
      return tools.conformance()
    default:
      out(USAGE)
      return 1
  }
}

/** The member that a rewind moves. With no options, a rewind moves each member. */
function rewindGroup(values: Record<string, unknown>): { groupMember?: number; groupSize?: number } {
  const groupMember = integer(values['group-member'] as string | undefined)
  const groupSize = integer(values['group-size'] as string | undefined)
  if (groupMember === undefined && groupSize === undefined) return {}
  if (groupMember === undefined || groupSize === undefined) throw new Error('Give --group-member and --group-size together')
  return { groupMember, groupSize }
}

async function host(runtime: Runtime, values: Record<string, unknown>, out: (line: string) => void): Promise<number> {
  const options: { name?: string; groupMember?: number; groupSize?: number } = {}
  if (typeof values['name'] === 'string') options.name = values['name']
  const member = integer(values['group-member'] as string | undefined)
  const size = integer(values['group-size'] as string | undefined)
  if (member !== undefined) options.groupMember = member
  if (size !== undefined) options.groupSize = size
  const instance = new Host(runtime, options)
  if (values['once']) {
    const counts = await instance.runOnce()
    const entries = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
    out(entries.map(([key, value]) => `${key}: ${value}`).join(', ') || 'No messages')
    return 0
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => instance.stop())
  await instance.run(integer(values['interval'] as string | undefined) ?? 100)
  return 0
}

