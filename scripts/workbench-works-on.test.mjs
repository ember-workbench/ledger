// The landing page shows the shared Ember Workbench "Works on" rack at the top of #servers: a gem
// for each host and each store that a package of the repo plugs into. Its source is
// workbench-works-on.json. scripts/build-site.mjs writes the rack with the copy of the kit in
// scripts/workbench-works-on/ (do not edit it), so the settings have no targets.
// After a release, run `node scripts/workbench-works-on/works-on.mjs --registries`, then
// `pnpm site`.
//
//   node --test scripts/workbench-works-on.test.mjs
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const KIT = new URL('./workbench-works-on/works-on.mjs', import.meta.url)
const SETTINGS = join(ROOT, 'workbench-works-on.json')
const read = (path) => readFileSync(join(ROOT, path), 'utf8')

test('the copy of the kit has no hand edit, and each entry names a package folder', async () => {
  assert.ok(existsSync(SETTINGS), 'workbench-works-on.json is missing')
  assert.ok(existsSync(KIT), 'scripts/workbench-works-on/ is missing')
  const { check } = await import(KIT.href)
  assert.deepEqual(check(ROOT), [])
})

test('the rack has a server package for each host, with Django', () => {
  const config = JSON.parse(readFileSync(SETTINGS, 'utf8'))
  // scripts/build-site.mjs writes the rack, so the kit writes no page.
  assert.deepEqual(config.targets, [])
  const servers = config.shelves[0].entries.map((entry) => [entry.host, entry.package, entry.registry, entry.path])
  assert.deepEqual(servers, [
    ['rails', 'ledger-rails', 'rubygems', 'ruby/ledger-rails'],
    ['django', 'ledger-django', 'pypi', 'python/ledger-django'],
    ['fastapi', 'ledger-fastapi', 'pypi', 'python/ledger-fastapi'],
    ['node', '@ledger-ts/server', 'npm', 'packages/server'],
  ])
  // The release kit publishes each PyPI package of the rack.
  const kit = JSON.parse(read('release-kit.json'))
  const published = kit.pypi.map((p) => p.name)
  for (const entry of config.shelves.flatMap((shelf) => shelf.entries))
    if (entry.registry === 'pypi') assert.ok(published.includes(entry.package), `${entry.package} is not in release-kit.json`)
})

test('the built landing page has the current rack at the top of #servers', async () => {
  const { END, START, readConfig, readHosts, renderRack } = await import(KIT.href)
  const { buildSite } = await import('./build-site.mjs')
  const files = buildSite(ROOT)
  for (const name of ['index.html', 'workbench-works-on.css', 'workbench-works-on.js']) {
    const path = `site/${name}`
    assert.ok(files.has(path), `the build does not write ${path}`)
    assert.ok(existsSync(join(ROOT, path)), `${path} is missing: run pnpm site`)
    assert.ok(read(path) === files.get(path), `${path} is not current: run pnpm site`)
  }
  assert.equal(files.get('site/workbench-works-on.css'), read('scripts/workbench-works-on/rack.css'))
  assert.equal(files.get('site/workbench-works-on.js'), read('scripts/workbench-works-on/rack.js'))

  const html = files.get('site/index.html')
  const rack = renderRack(readConfig(ROOT), readHosts(ROOT))
  assert.ok(html.includes(`${START}\n<!-- prettier-ignore -->\n${rack}\n`), 'the rack is not between the markers')
  assert.equal(html.split(START).length, 2, 'the page has one rack')
  assert.ok(html.includes(END))
  assert.ok(html.includes('href="workbench-works-on.css"'))
  assert.ok(html.includes('<script src="workbench-works-on.js" defer></script>'))

  // The section starts with the eyebrow, the heading and the lead. The rack comes next.
  const at = html.indexOf('<section class="section" id="servers"')
  assert.ok(at >= 0, 'the page has no #servers section')
  const top = html.slice(at, html.indexOf(START))
  assert.match(top, /<p class="eyebrow">Works on<\/p>/)
  assert.doesNotMatch(top, /<pre|<ul class="cards"/)

  // Only the landing page loads the rack.
  for (const [path, text] of files) if (path.startsWith('site/guide/')) assert.doesNotMatch(text, /workbench-works-on/, path)
})
