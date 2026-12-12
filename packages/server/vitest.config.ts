import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    fileParallelism: false,
    // The tests read the suites of the repository, not the copy that the build puts in the package.
    env: { LEDGER_CONFORMANCE: fileURLToPath(new URL('../../conformance', import.meta.url)) },
  },
})
