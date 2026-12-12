import { it } from 'vitest'
import { RuntimeRunner, StoreRunner } from '../../src/conformance/index.js'
import type { MessageStore } from '../../src/index.js'
import { FixedClock } from '../../src/testing.js'
import { accountProjection, accountRuntime, readView } from './account.js'

/** One test for each case of the store suite. */
export function storeSuite(store: () => MessageStore) {
  for (const kase of new StoreRunner(null as never).cases()) {
    it(`store: ${kase.name}`, async (context) => {
      const runner = new StoreRunner(store())
      if (!runner.supported(kase)) return context.skip()
      await runner.run(kase)
    })
  }
}

/** One test for each case of the runtime suite. */
export function runtimeSuite(store: () => MessageStore) {
  for (const kase of new RuntimeRunner(null as never, accountRuntime, accountProjection).cases()) {
    it(`runtime: ${kase.name}`, async () => {
      const clock = new FixedClock('2026-01-01T00:00:00Z')
      const runtime = (messageStore: MessageStore) => accountRuntime(messageStore, { clock: clock.now })
      await new RuntimeRunner(store(), runtime, accountProjection, { readView, clock }).run(kase)
    })
  }
}
