#!/usr/bin/env node
// Builds the site in site/: the landing page from site/_src/index.html, and the guide pages from
// the Markdown documents of the repo. Each page gets the Ember Workbench footer.
//
//   node scripts/build-site.mjs           write the pages that changed
//   node scripts/build-site.mjs --check   exit 1 when a page is old or a local link is broken
//
// The code blocks are highlighted here, with Prism, so the pages load no script for it. The demo
// app is built into site/demo/ by the Pages workflow; it is not in git.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Marked } from 'marked'
import { renderFooter } from './workbench-footer/footer.mjs'
import { readConfig as readRackConfig, readHosts, renderRack, stampPage } from './workbench-works-on/works-on.mjs'

const require = createRequire(import.meta.url)
const Prism = require('prismjs')
const loadLanguages = require('prismjs/components/index.js')
loadLanguages.silent = true
loadLanguages(['ruby', 'python', 'typescript', 'bash', 'json', 'http', 'yaml', 'sql', 'markup-templating', 'handlebars'])

const REPO = 'https://github.com/ember-workbench/ledger'
const SITE = 'https://ember-workbench.dev/ledger/'

/** The pages of the guide: the group in the side list, the title, the source, the page. */
export const PAGES = [
  ['Start', 'Start here', 'docs/guide.md', 'index.html'],
  ['Start', 'The terms', 'docs/terms.md', 'terms.html'],
  ['Servers', 'Rails', 'ruby/ledger-rails/README.md', 'rails.html'],
  ['Servers', 'Django', 'python/ledger-django/README.md', 'django.html'],
  ['Servers', 'FastAPI', 'python/ledger-fastapi/README.md', 'fastapi.html'],
  ['Servers', 'The Python core', 'python/ledger-core/README.md', 'python-core.html'],
  ['Servers', 'Node', 'packages/server/README.md', 'node.html'],
  ['Client', 'The Ember client', 'packages/ember/README.md', 'ember.html'],
  ['Reference', 'HTTP and topics', 'docs/http.md', 'http.html'],
  ['Reference', 'Views, processes and clocks', 'docs/views-and-processes.md', 'views-and-processes.html'],
  ['Reference', 'The SQL table', 'docs/sql-table.md', 'sql-table.html'],
  ['Reference', 'Testing', 'docs/testing.md', 'testing.html'],
  ['Reference', 'The command line', 'docs/cli.md', 'cli.html'],
  ['Reference', 'The conformance suites', 'conformance/README.md', 'conformance.html'],
  ['Reference', 'The Scribe changes', 'docs/scribe-changes.md', 'scribe-changes.html'],
  ['Project', 'The demo', 'examples/rewards/README.md', 'demo.html'],
  ['Project', 'The demo app', 'examples/rewards/app/README.md', 'demo-app.html'],
  ['Project', 'The plan', 'docs/plan.md', 'plan.html'],
  ['Project', 'The repository', 'README.md', 'repository.html'],
]

const ALIASES = {
  ts: 'typescript',
  js: 'javascript',
  sh: 'bash',
  shell: 'bash',
  console: 'bash',
  rb: 'ruby',
  py: 'python',
  hbs: 'handlebars',
}

const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const unescape = (html) =>
  html
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')

/** The code as HTML, with the Prism token spans when Prism has the language. */
export function highlight(code, lang) {
  const name = ALIASES[lang] ?? lang
  const grammar = name ? Prism.languages[name] : undefined
  return grammar ? Prism.highlight(code, grammar, name) : esc(code)
}

/** A function that gives a GitHub-style ID for a heading, unique in one page. */
export function slugger() {
  const seen = new Map()
  return (text) => {
    const base = unescape(text)
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-')
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n ? `${base}-${n}` : base
  }
}

/** The link of a page of the guide for a Markdown link of the source `from`. */
export function rewriteHref(href, from) {
  if (/^([a-z]+:|#)/i.test(href)) return href
  const [path, hash] = href.split('#')
  const target = posix.normalize(posix.join(posix.dirname(from), path))
  const page = PAGES.find(([, , source]) => source === target)
  const anchor = hash ? `#${hash}` : ''
  if (page) return `${page[3]}${anchor}`
  if (path.endsWith('/')) return `${REPO}/tree/main/${target.replace(/\/$/, '')}${anchor}`
  return `${REPO}/blob/main/${target}${anchor}`
}

function head({ title, description, canonical, up }) {
  return `<head>
<script>if (location.hostname === 'joegaudet.com') location.replace('https://ember-workbench.dev/ledger' + location.pathname.slice(7) + location.search + location.hash)</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<meta name="theme-color" content="#0b0b14">
<link rel="icon" href="${up}favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&amp;family=JetBrains+Mono:wght@400;600&amp;display=swap">
<link rel="stylesheet" href="${up}site.css">
<link rel="stylesheet" href="${up}workbench-footer.css">
<script src="${up}site.js"></script>
</head>`
}

function bar(up) {
  return `<a class="skip" href="#main">Skip to the content</a>
<nav class="site-nav" aria-label="Site">
<div class="container">
<a href="${up}index.html" class="brand-link"><img src="${up}logo.svg" alt="" width="28" height="28">Ledger</a>
<ul>
<li><a href="${up}guide/index.html">Guide</a></li>
<li><a href="${up}index.html#demo">Demo</a></li>
<li class="wide-only"><a href="${REPO}">GitHub</a></li>
<li><button type="button" class="theme-toggle" data-theme-toggle aria-label="Change to the dark theme">Dark</button></li>
</ul>
</div>
</nav>`
}

const footerBlock = (footer) =>
  `<!-- workbench-footer: written by scripts/build-site.mjs from workbench-footer.json; do not edit -->\n<!-- prettier-ignore -->\n${footer}\n<!-- /workbench-footer -->`

function sideNav(current) {
  const groups = [...new Set(PAGES.map(([group]) => group))]
  const lists = groups
    .map((group) => {
      const items = PAGES.filter(([g]) => g === group)
        .map(([, title, , page]) => `<li><a href="${page}"${page === current ? ' aria-current="page"' : ''}>${esc(title)}</a></li>`)
        .join('\n')
      return `<h2>${group}</h2>\n<ul>\n${items}\n</ul>`
    })
    .join('\n')
  return `<nav class="guide-nav" aria-label="Guide">
<details open>
<summary>The pages of the guide</summary>
<div>
${lists}
</div>
</details>
<script>if (!matchMedia('(min-width: 992px)').matches) document.currentScript.previousElementSibling.open = false</script>
</nav>`
}

/** The HTML of one Markdown document, with IDs on the headings and the links of the guide. */
function renderMarkdown(markdown, source) {
  const slug = slugger()
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens)
        if (depth === 1) return `<h1>${html}</h1>\n`
        const plain = unescape(this.parser.parseInline(tokens, this.parser.textRenderer))
        const id = slug(plain)
        const link = depth === 2 ? `<a class="section-link" href="#${id}" aria-label="Link to “${esc(plain)}”">#</a>` : ''
        return `<h${depth} id="${id}">${html}${link}</h${depth}>\n`
      },
      code({ text, lang }) {
        const name = (lang ?? '').trim().split(/\s/)[0]
        const cls = name ? ` class="language-${esc(ALIASES[name] ?? name)}"` : ''
        return `<pre><code${cls}>${highlight(text, name)}</code></pre>\n`
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens)
        const t = title ? ` title="${esc(title)}"` : ''
        return `<a href="${esc(rewriteHref(href, source))}"${t}>${text}</a>`
      },
    },
  })
  return marked
    .parse(markdown)
    .replace(/<table>/g, '<div class="table-wrap"><table>')
    .replace(/<\/table>/g, '</table></div>')
}

/** The plain text of the first paragraph, for the description of a page. */
function firstParagraph(html) {
  const p = html.match(/<p>([\s\S]*?)<\/p>/)
  const text = p
    ? unescape(p[1].replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim()
    : ''
  return text.length > 200 ? `${text.slice(0, 197).replace(/\s+\S*$/, '')}…` : text
}

function guidePage(root, config, family, [, title, source, page]) {
  const body = renderMarkdown(readFileSync(join(root, source), 'utf8'), source)
  const footer = renderFooter(config, family, { up: '../', page: `guide/${page}` })
  return `<!doctype html>
<!-- Written by scripts/build-site.mjs from ${source}. Do not edit: change the source, then run pnpm site. -->
<html lang="en">
${head({
  title: page === 'index.html' ? 'The Ledger guide' : `${title}: the Ledger guide`,
  description: firstParagraph(body),
  canonical: `${SITE}guide/${page === 'index.html' ? '' : page}`,
  up: '../',
})}
<body>
${bar('../')}
<div class="container guide">
${sideNav(page)}
<main id="main" class="doc">
${body}<p class="doc-source">The source of this page is <a href="${REPO}/blob/main/${source}"><code>${source}</code></a>.</p>
</main>
</div>
${footerBlock(footer)}
</body>
</html>
`
}

function landingPage(root, config, family) {
  const source = readFileSync(join(root, 'site/_src/index.html'), 'utf8')
  const footer = renderFooter(config, family, { up: '', page: 'index.html' })
  if (!source.includes('<!-- workbench-footer -->')) throw new Error('site/_src/index.html has no <!-- workbench-footer --> marker')
  return source
    .replace(
      '<!doctype html>',
      '<!doctype html>\n<!-- Written by scripts/build-site.mjs from site/_src/index.html. Do not edit: change the source, then run pnpm site. -->',
    )
    .replace(/<pre><code class="language-([\w-]+)">([\s\S]*?)<\/code><\/pre>/g, (_, lang, code) => {
      return `<pre><code class="language-${lang}">${highlight(unescape(code), lang)}</code></pre>`
    })
    .replace('<!-- workbench-footer -->', footerBlock(footer))
}

// The Works on rack of Ember Workbench: a gem for each host of the server packages. The copy of
// the kit is in scripts/workbench-works-on/ (do not edit it), and the settings are in
// workbench-works-on.json. The settings have `"targets": []`, because this script writes the
// rack between the two markers of the kit in site/_src/index.html. After a release, run
// `node scripts/workbench-works-on/works-on.mjs --registries`, then `pnpm site`.
function worksOn(root, html) {
  return stampPage(html, renderRack(readRackConfig(root), readHosts(root)), '')
}

/** Each file of the site: a map from the path in the repo to its text. */
export function buildSite(root) {
  const config = JSON.parse(readFileSync(join(root, 'workbench-footer.json'), 'utf8'))
  const family = JSON.parse(readFileSync(join(root, 'scripts/workbench-footer/family.json'), 'utf8'))
  const files = new Map()
  files.set('site/index.html', worksOn(root, landingPage(root, config, family)))
  for (const entry of PAGES) files.set(`site/guide/${entry[3]}`, guidePage(root, config, family, entry))
  files.set('site/workbench-footer.css', readFileSync(join(root, 'scripts/workbench-footer/footer.css'), 'utf8'))
  files.set('site/workbench-works-on.css', readFileSync(join(root, 'scripts/workbench-works-on/rack.css'), 'utf8'))
  files.set('site/workbench-works-on.js', readFileSync(join(root, 'scripts/workbench-works-on/rack.js'), 'utf8'))
  return files
}

/** The broken local links of the built pages: a missing file, or a missing ID in the page. */
export function linkProblems(files, root) {
  const text = (path) => files.get(path) ?? (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null)
  const problems = []
  for (const [path, html] of files) {
    if (!path.endsWith('.html')) continue
    const page = html.replace(/<script>[\s\S]*?<\/script>/g, '')
    for (const [, attr] of page.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      const href = unescape(attr)
      if (/^([a-z]+:|\/\/)/i.test(href)) continue
      const [file, hash] = href.split('#')
      let target = file ? posix.normalize(posix.join(posix.dirname(path), file)) : path
      if (target.endsWith('/') || file.endsWith('/')) target = posix.join(target, 'index.html')
      // The demo app is built into site/demo/ by the Pages workflow.
      if (target.startsWith('site/demo/')) continue
      const body = text(target)
      if (body === null) problems.push(`${path}: ${href}: no file ${target}`)
      else if (hash && target.endsWith('.html') && !body.includes(`id="${hash}"`)) problems.push(`${path}: ${href}: no id "${hash}"`)
    }
  }
  return problems
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const files = buildSite(root)
  const problems = linkProblems(files, root)
  if (process.argv[2] === '--check') {
    for (const [path, text] of files) {
      const now = existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null
      if (now !== text) problems.push(`${path} is old: run pnpm site`)
    }
    for (const p of problems) console.error(`site: ${p}`)
    if (!problems.length) console.log('site: ok')
    process.exit(problems.length ? 1 : 0)
  }
  const changed = []
  for (const [path, text] of files) {
    const file = join(root, path)
    if (existsSync(file) && readFileSync(file, 'utf8') === text) continue
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    changed.push(path)
  }
  console.log(`site: ${changed.length ? `wrote ${changed.join(', ')}` : 'no change'}`)
  for (const p of problems) console.error(`site: ${p}`)
  process.exit(problems.length ? 1 : 0)
}
