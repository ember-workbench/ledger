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

const OPTIONS = {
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
} as const

const parse = (argv: string[]) => parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })

/** What a command gets: the runtime, the options, and the arguments after the module. */
interface Invocation {
  runtime: Runtime
  tools: Tools
  values: ReturnType<typeof parse>['values']
  rest: string[]
  out: (line: string) => void
}

function argument({ rest }: Invocation, label: string): string {
  const value = rest[0]
  if (value === undefined) throw new Error(`Give the ${label}`)
  return value
}

/** The commands. A Map has no inherited names, so an unknown command is not found. */
const COMMANDS = new Map<string, (run: Invocation) => Promise<number>>([
  ['host', (run) => host(run.runtime, run.values, run.out)],
  ['streams', (run) => run.tools.streams(argument(run, 'category'))],
  [
    'read',
    (run) =>
      run.tools.read(argument(run, 'stream or category'), {
        position: integer(run.values.position) ?? null,
        limit: integer(run.values.limit) ?? 100,
      }),
  ],
  ['replay', (run) => run.tools.replay(argument(run, 'stream'))],
  ['rebuild', (run) => run.tools.rebuild(argument(run, 'view'))],
  ['rewind', (run) => run.tools.rewind(argument(run, 'name'), new Host(run.runtime, groupOf(run.values)))],
  ['snapshots-drop', (run) => run.tools.dropSnapshots(argument(run, 'category'), run.rest[1] ?? null)],
  ['contract', (run) => run.tools.contract(run.values.output ?? 'ledger-contract.json')],
  ['conformance', conformance],
])

async function conformance({ values, tools, out }: Invocation): Promise<number> {
  if (values.yes) return tools.conformance()
  out('ledger: the suite writes streams in new test categories. Use a test database, and give --yes')
  return 1
}

export async function main(argv: string[], out: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Promise<number> {
  const { values, positionals } = parse(argv)
  const [command, specifier, ...rest] = positionals
  if (values.help || !command || !specifier) {
    out(USAGE)
    return values.help ? 0 : 1
  }
  const runtime = await loadRuntime(specifier)
  const run = COMMANDS.get(command)
  if (!run) {
    out(USAGE)
    return 1
  }
  return run({ runtime, tools: new Tools(runtime, out), values, rest, out })
}

/** The member that a host is. With no options, the host has no group, and a rewind moves each member. */
function groupOf(values: Invocation['values']): { groupMember?: number; groupSize?: number } {
  const groupMember = integer(values['group-member'])
  const groupSize = integer(values['group-size'])
  if (groupMember === undefined && groupSize === undefined) return {}
  if (groupMember === undefined || groupSize === undefined) throw new Error('Give --group-member and --group-size together')
  return { groupMember, groupSize }
}

function hostOptions(values: Invocation['values']): { name?: string; groupMember?: number; groupSize?: number } {
  return { ...groupOf(values), ...(values.name === undefined ? {} : { name: values.name }) }
}

async function host(runtime: Runtime, values: Invocation['values'], out: (line: string) => void): Promise<number> {
  const instance = new Host(runtime, hostOptions(values))
  if (values.once) {
    const counts = await instance.runOnce()
    const entries = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
    out(entries.map(([key, value]) => `${key}: ${value}`).join(', ') || 'No messages')
    return 0
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => instance.stop())
  await instance.run(integer(values.interval) ?? 100)
  return 0
}

