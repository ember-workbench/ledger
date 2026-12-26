// Tests of the site build: node --test scripts/build-site.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSite, highlight, linkProblems, rewriteHref, slugger } from './build-site.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('slugger gives GitHub-style IDs, unique in a page', () => {
  const slug = slugger()
  assert.equal(slug('Send a command'), 'send-a-command')
  assert.equal(slug('Views, processes and clocks'), 'views-processes-and-clocks')
  assert.equal(slug('The `ledger.handled` marker'), 'the-ledgerhandled-marker')
  assert.equal(slug('Send a command'), 'send-a-command-1')
})

test('rewriteHref sends a guide source to its page, and other repo paths to GitHub', () => {
  assert.equal(rewriteHref('plan.md', 'docs/http.md'), 'plan.html')
  assert.equal(rewriteHref('../../docs/http.md#topics', 'ruby/ledger-rails/README.md'), 'http.html#topics')
  assert.equal(rewriteHref('../../README.md', 'packages/server/README.md'), 'repository.html')
  assert.equal(rewriteHref('LICENSE', 'README.md'), 'https://github.com/ember-workbench/ledger/blob/main/LICENSE')
  assert.equal(rewriteHref('conformance/store/', 'README.md'), 'https://github.com/ember-workbench/ledger/tree/main/conformance/store')
  assert.equal(rewriteHref('#the-answer', 'docs/http.md'), '#the-answer')
  assert.equal(rewriteHref('https://example.com/x', 'docs/http.md'), 'https://example.com/x')
})

test('highlight marks the tokens of a language, and escapes text with no language', () => {
  assert.match(highlight('class A < B\nend', 'ruby'), /<span class="token keyword">class<\/span>/)
  assert.equal(highlight('a < b', 'text'), 'a &lt; b')
})

test('the built site has the guide pages and the highlighted code', () => {
  const files = buildSite(root)
  const index = files.get('site/index.html')
  assert.ok(index.includes('<span class="token keyword">class</span>'))
  assert.ok(!index.includes('<!-- workbench-footer -->'))
  const http = files.get('site/guide/http.html')
  assert.ok(http.includes('<h2 id="send-a-command">Send a command<a class="section-link" href="#send-a-command"'))
  assert.ok(http.includes('aria-current="page"'))
})

test('each page has the header, its search and the footer of the Workbench, one time', () => {
  for (const [path, html] of buildSite(root)) {
    if (!path.endsWith('.html')) continue
    assert.equal(html.split('<header class="wb-header">').length, 2, path)
    assert.equal(html.split('<footer class="wb-footer">').length, 2, path)
    for (const where of ['header', 'footer']) assert.ok(html.includes(`data-workbench-search="${where}"`), `${path}: the ${where} search`)
    assert.ok(html.includes(path === 'site/index.html' ? 'href="workbench-landing.css"' : 'href="../workbench-guide.css"'), path)
    assert.ok(!html.includes('<!-- workbench-header -->'), path)
  }
})

test('the styles of the Workbench are copies of the kit', () => {
  const files = buildSite(root)
  for (const part of ['footer', 'landing', 'guide'])
    assert.equal(files.get(`site/workbench-${part}.css`), readFileSync(join(root, `scripts/workbench-footer/${part}.css`), 'utf8'))
})

test('each local link and anchor of the built site resolves', () => {
  const files = buildSite(root)
  assert.deepEqual(linkProblems(files, root), [])
})

test('the site on disk is current', () => {
  for (const [path, text] of buildSite(root)) {
    assert.equal(readFileSync(join(root, path), 'utf8'), text, `${path} is old: run pnpm site`)
  }
})
