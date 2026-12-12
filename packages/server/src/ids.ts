import { createHash } from 'node:crypto'

/** The namespace of the deterministic IDs: the version 5 UUID of https://ember-workbench.dev/ledger. */
export const LEDGER_NAMESPACE = '5d34d73d-8361-5ddc-a555-1b104520fee1'

/**
 * The version 5 UUID of a name in the Ledger namespace. A process and a clock give each command
 * such an ID, so a second run of the same step sends the same ID, and the runtime replays it
 * (idempotence check 1). The IDs are the same in each language.
 */
export function uuid5(name: string, namespace: string = LEDGER_NAMESPACE): string {
  const bytes = createHash('sha1')
    .update(Buffer.from(namespace.replace(/-/g, ''), 'hex'))
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
