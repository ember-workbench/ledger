// The build of the demo app: Vite, with no Embroider and no ember-cli.
//
// - ember-source keeps its modules in dist/packages. The `renamed-modules` map of ember-source
//   gives the module names (`@ember/component`, `@glimmer/tracking`, ...).
// - The templates are `precompileTemplate(...)` calls. A Babel plugin compiles them at build time,
//   after esbuild removes the TypeScript.
// - The app runs the Node demo server in the page. The shims give it the Node APIs that it uses.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { transformAsync } from '@babel/core'
import templateCompilation from 'babel-plugin-ember-template-compilation'
import { defineConfig, type Plugin } from 'vite'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const require = createRequire(import.meta.url)

const emberPackage = JSON.parse(readFileSync(require.resolve('ember-source/package.json'), 'utf8'))
const renamed: Record<string, string> = emberPackage['ember-addon']['renamed-modules']
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const emberNames = Object.keys(renamed).map((name) => name.replace(/(\/index)?\.js$/, ''))
const emberModules = Object.entries(renamed).map(([name, file]) => ({
  find: new RegExp(`^${escape(name.replace(/(\/index)?\.js$/, ''))}$`),
  replacement: file,
}))

const packages = here('../../../packages')

/** Compiles the `precompileTemplate` calls of the app and of @ledger-ts/ember. */
function templates(): Plugin {
  // The ES module of the compiler. The AMD bundle (dist/ember-template-compiler.js) goes away in ember-source 7.
  const compiler = import(require.resolve('ember-source/ember-template-compiler/index.js'))
  return {
    name: 'ember-templates',
    async transform(code, id) {
      const file = id.split('?')[0]!
      if (!/\.(ts|js)$/.test(file) || !code.includes('precompileTemplate')) return null
      const result = await transformAsync(code, {
        filename: file,
        babelrc: false,
        configFile: false,
        sourceMaps: true,
        plugins: [[templateCompilation, { compiler: await compiler, targetFormat: 'wire' }]],
      })
      return result?.code ? { code: result.code, map: result.map } : null
    },
  }
}

export default defineConfig({
  // GitHub Pages serves the site under /ledger/. The app is in /ledger/demo/.
  base: process.env['DEMO_BASE'] ?? './',
  resolve: {
    alias: [
      { find: '@embroider/macros', replacement: here('./src/shims/embroider-macros.ts') },
      { find: /^(node:)?crypto$/, replacement: here('./src/shims/node-crypto.ts') },
      { find: /^(node:)?async_hooks$/, replacement: here('./src/shims/async-hooks.ts') },
      { find: /^buffer$/, replacement: require.resolve('buffer/') },
      { find: /^@ledger-ts\/server$/, replacement: `${packages}/server/src/index.ts` },
      { find: /^@ledger-ts\/server\/scribe$/, replacement: `${packages}/server/src/scribe.ts` },
      { find: /^@ledger-ts\/ember$/, replacement: `${packages}/ember/src/index.ts` },
      { find: /^@ledger-ts\/ember\/client$/, replacement: `${packages}/ember/src/client/index.ts` },
      { find: /^@ledger-ts\/ember\/components\/(.*)$/, replacement: `${packages}/ember/src/components/$1.ts` },
      ...emberModules,
    ],
  },
  plugins: [templates()],
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 2000 },
  esbuild: { target: 'es2022' },
  // The dev server must not bundle a second copy of Ember: the app, the addons and the inspector
  // use the one ember-source.
  optimizeDeps: {
    exclude: ['ember-source', '@ember/test-waiters', '@glimmer/component', '@ledger-ts/server', '@ledger-ts/ember', ...emberNames],
  },
})
