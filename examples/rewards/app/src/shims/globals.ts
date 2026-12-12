// The Node globals that @ledger-ts/server reads: Buffer (the UUID v5 of the IDs). Import this
// module before the others.
import { Buffer } from 'buffer'

const scope = globalThis as { Buffer?: unknown }
scope.Buffer ??= Buffer
