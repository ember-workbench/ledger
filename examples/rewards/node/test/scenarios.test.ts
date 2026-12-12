// The scenarios of the demo (../../scenarios), on the memory store. Each case starts at
// 2026-01-01T00:00:00Z.
import { it } from 'vitest'
import { MemoryStore, type MessageStore } from '@ledger-ts/server'
import { RuntimeRunner } from '@ledger-ts/server/conformance'
import { FixedClock } from '@ledger-ts/server/testing'
import { accountProjection, readView, rewardsRuntime } from '../src/index.js'
import { scenarios } from '../src/scenarios.js'

for (const kase of scenarios()) {
  it(kase.name, async () => {
    const clock = new FixedClock('2026-01-01T00:00:00Z')
    const runtime = (store: MessageStore) => rewardsRuntime(store, { clock: clock.now })
    await new RuntimeRunner(new MemoryStore(), runtime, accountProjection, { readView, clock }).run(kase)
  })
}
