import { describe } from 'vitest'
import { MemoryStore } from '../src/index.js'
import { runtimeSuite, storeSuite } from './support/suites.js'

describe('memory store', () => {
  const store = new MemoryStore()
  storeSuite(() => store)
})

describe('memory runtime', () => {
  runtimeSuite(() => new MemoryStore())
})
