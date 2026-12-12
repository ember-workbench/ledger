import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const server = (path: string) => fileURLToPath(new URL(`../../../packages/server/src/${path}`, import.meta.url))

// The tests run on the source of @ledger-ts/server, so they need no build.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@ledger-ts\/server$/, replacement: server('index.ts') },
      { find: /^@ledger-ts\/server\/conformance$/, replacement: server('conformance/index.ts') },
      { find: /^@ledger-ts\/server\/testing$/, replacement: server('testing.ts') },
      { find: /^@ledger-ts\/server\/scribe$/, replacement: server('scribe.ts') },
    ],
  },
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
  },
})
