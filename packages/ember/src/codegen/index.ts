/** A field of ledger-contract.json. */
interface ContractField {
  name: string
  type: string
  required?: boolean
}

/** The parts of ledger-contract.json (conformance/contract.schema.json) that the types use. */
export interface LedgerContract {
  format: number
  server?: string
  commands: Array<{
    type: string
    title?: string
    category: string
    idField: string
    mode: 'direct' | 'async'
    entityFrom?: string
    fields: ContractField[]
    rejections: Array<{ event: string; reasons: string[] }>
  }>
  events: Array<{ type: string; schemaVersion: number; fields: ContractField[] }>
  presenters: Array<{ name: string; category: string; fields: ContractField[] }>
}

export interface GenerateOptions {
  /** The module of `commandRef` and `presenterRef`. The default is `@ledger-ts/ember`. */
  importFrom?: string
  /** The name of the contract file, for the header. */
  source?: string
}

const TS_TYPES: Record<string, string> = {
  string: 'string',
  integer: 'number',
  number: 'number',
  boolean: 'boolean',
  time: 'string',
  date: 'string',
  json: 'unknown',
  object: 'Record<string, unknown>',
  array: 'unknown[]',
}

/** `points.credit_rejected` and `points_account` give `PointsCreditRejected` and `PointsAccount`. */
export function pascalName(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

const key = (name: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name))

function shape(fields: ContractField[], indent = '  '): string {
  if (fields.length === 0) return 'Record<string, never>'
  const lines = fields.map((field) => `${indent}${key(field.name)}${field.required ? '' : '?'}: ${TS_TYPES[field.type] ?? 'unknown'}`)
  return `{\n${lines.join('\n')}\n}`
}

/** Gives a name that the file does not have yet. `suffix` tells two equal names apart. */
type Unique = (name: string, suffix: string) => string

function uniqueNames(): Unique {
  const names = new Set<string>()
  return (name, suffix) => {
    // An identifier does not start with a digit.
    const first = /^\d/.test(name) ? `_${name}` : name
    let chosen = first
    for (let count = 1; names.has(chosen); count++) chosen = `${first}${suffix}${count > 1 ? count : ''}`
    names.add(chosen)
    return chosen
  }
}

/** The data type of each event, and the map of them. */
function eventLines(contract: LedgerContract, unique: Unique): string[] {
  const out: string[] = []
  const events = [...contract.events]
    .sort((a, b) => a.type.localeCompare(b.type))
    .map((event) => ({ ...event, name: unique(`${pascalName(event.type)}Data`, 'Event') }))
  for (const event of events) {
    out.push(`/** The data of \`${event.type}\`, schema version ${event.schemaVersion}. */`)
    out.push(event.fields.length ? `export interface ${event.name} ${shape(event.fields)}` : `export type ${event.name} = ${shape([])}`, '')
  }
  out.push('/** The data type of each event type. Use it with `eventData<LedgerEvents, ...>()`. */')
  out.push('export interface LedgerEvents {')
  for (const event of events) out.push(`  ${JSON.stringify(event.type)}: ${event.name}`)
  out.push('}', '')
  return out
}

function commandLines(command: LedgerContract['commands'][number], unique: Unique): string[] {
  // The entity ID of a command with entityFrom comes from the Scribe context, not the arguments.
  const args = command.fields.filter((field) => !(command.entityFrom && field.name === command.idField))
  const context = command.entityFrom ? `{ ${key(command.entityFrom)}: string }` : 'Record<string, string>'
  const reasons = [...new Set(command.rejections.flatMap((rejection) => rejection.reasons))].sort()
  const reason = reasons.length ? reasons.map((value) => JSON.stringify(value)).join(' | ') : 'never'
  return [
    `/** ${command.title ?? command.type}. Mode: ${command.mode}. */`,
    `export const ${unique(pascalName(command.type), 'Command')} = commandRef<${shape(args)}, ${context}, ${reason}>(${JSON.stringify(command.type)})`,
    '',
  ]
}

function presenterLines(presenter: LedgerContract['presenters'][number], unique: Unique): string[] {
  return [
    `/** The presenter \`${presenter.name}\` of the category \`${presenter.category}\`. */`,
    `export const ${unique(pascalName(presenter.name), 'Presenter')} = presenterRef<${shape(presenter.fields)}>(${JSON.stringify(presenter.name)}, ${JSON.stringify(presenter.category)})`,
    '',
  ]
}

/** Writes TypeScript refs for the commands and presenters of a contract, and the event data types. */
export function generateTypes(contract: LedgerContract, options: GenerateOptions = {}): string {
  if (contract.format !== 1) throw new Error(`The contract format ${contract.format} is not supported. This generator reads format 1.`)
  const unique = uniqueNames()
  const out: string[] = [
    `// Written by ledger-ember-types from ${options.source ?? 'ledger-contract.json'}. Do not edit.`,
    `// ${contract.server ?? 'Ledger'}, contract format ${contract.format}.`,
    `import { commandRef, presenterRef } from '${options.importFrom ?? '@ledger-ts/ember'}'`,
    '',
    ...eventLines(contract, unique),
  ]
  for (const command of contract.commands) out.push(...commandLines(command, unique))
  for (const presenter of contract.presenters) out.push(...presenterLines(presenter, unique))
  return `${out.join('\n').trimEnd()}\n`
}
