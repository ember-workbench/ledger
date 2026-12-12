#!/usr/bin/env node
// Writes TypeScript refs from ledger-contract.json:
//   ledger-ember-types ledger-contract.json app/ledger/contract.ts [--import @ledger-ts/ember]
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { generateTypes } from '../dist/codegen/index.js'

const args = process.argv.slice(2)
const importAt = args.indexOf('--import')
const importFrom = importAt >= 0 ? args.splice(importAt, 2)[1] : undefined
const [input, output] = args
if (!input) {
  console.error('Usage: ledger-ember-types <ledger-contract.json> [out.ts] [--import <module>]')
  process.exit(2)
}
const source = generateTypes(JSON.parse(readFileSync(input, 'utf8')), { importFrom, source: basename(input) })
if (output) {
  writeFileSync(output, source)
  console.log(`Wrote ${output}`)
} else {
  process.stdout.write(source)
}
