import { MemoryStore } from '../../src/index.js'
import { accountRuntime } from './account.js'

/** The module of the CLI tests: it exports a runtime with one account. */
export const runtime = accountRuntime(new MemoryStore())
await runtime.sendCommand('account.open', { id: 'c1', data: { accountId: 'a1', customerId: 'x' } })
await runtime.sendCommand('account.deposit', { id: 'c2', data: { accountId: 'a1', depositId: 'd1', amount: 10 } })
