#!/usr/bin/env node
// Renders docs/social-card.html to site/social-card.png (1200x630), with the Chromium of
// Playwright. Run it after a change to the card or to the headline: pnpm site:card
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  await page.goto(pathToFileURL(resolve(root, 'docs/social-card.html')).href, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: resolve(root, 'site/social-card.png') })
  console.log('social card: wrote site/social-card.png')
} finally {
  await browser.close()
}
