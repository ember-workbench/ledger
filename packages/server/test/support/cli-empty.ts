import { MemoryStore, Runtime } from '../../src/index.js'

/** A module of the CLI tests: its default export is a function that gives a runtime with no handler. */
export default async () => new Runtime({ messageStore: new MemoryStore(), handlers: [] })
