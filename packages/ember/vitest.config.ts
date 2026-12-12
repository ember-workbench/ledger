import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// ember-source keeps its modules in dist/packages. An Ember build resolves the module names
// through the `renamed-modules` map of ember-source; the tests use the same map.
const require = createRequire(import.meta.url)
const emberPackage = JSON.parse(readFileSync(require.resolve('ember-source/package.json'), 'utf8'))
const renamed: Record<string, string> = emberPackage['ember-addon']['renamed-modules']
const emberModules = Object.entries(renamed).map(([name, file]) => ({
  find: new RegExp(`^${name.replace(/(\/index)?\.js$/, '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`),
  replacement: file,
}))

export default defineConfig({
  resolve: {
    alias: [{ find: '@embroider/macros', replacement: here('./test/support/embroider-macros.ts') }, ...emberModules],
  },
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/support/setup-ember.ts'],
    testTimeout: 30_000,
    server: { deps: { inline: [/ember-source/, /@ember\/test-waiters/] } },
  },
})
