import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { check } from './release-kit/release-kit.mjs'

test('the release kit is current', () => {
  assert.deepEqual(check(fileURLToPath(new URL('..', import.meta.url))), [])
})
