#!/usr/bin/env node
import { main } from './cli.js'

main(process.argv.slice(2)).then(
  (status) => process.exit(status),
  (error: unknown) => {
    process.stderr.write(`ledger: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  },
)
