// The parts of the core that the conformance suites do not reach.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  command,
  entity,
  EntityStore,
  event,
  field,
  formatTime,
  handler,
  HandlerContext,
  MemoryStore,
  projection,
  toNewMessage,
} from '../src/index.js'
import { FixedClock, handle } from '../src/testing.js'

const Marked = event('test.marked', { name: field.string({ required: true }) })
const Board = entity('Board', { id: field.string(), marks: field.json<Record<string, boolean>>() })
const boardProjection = projection(Board).apply(Marked, (board, marked) => {
  board.marks ??= {}
  board.marks[marked.data.name] = true
})
const mark = (name: string) => toNewMessage(Marked.create({ name }))

describe('a json field of an entity', () => {
  it('has its own value in each row of a replay', async () => {
    const store = new MemoryStore()
    await store.write([mark('a'), mark('b')], 'board-1')
    const rows = await new EntityStore(store, boardProjection, 'board').replay('1')
    expect(rows.map(([, state]) => state['marks'])).toEqual([{ a: true }, { a: true, b: true }])
  })

  it('does not change in the entity of a handler test when the handler changes its copy', async () => {
    const Clear = command('test.clear', { boardId: field.string({ required: true }) }, { idField: 'boardId' })
    const boards = handler({ category: 'board', projection: boardProjection }).handle(Clear, (_command, board) => {
      delete board.marks!['a']
    })
    const result = await handle(boards, Clear.create({ boardId: '1' }), { given: [Marked.create({ name: 'a' })] })
    expect(result.entity.marks).toEqual({ a: true })
  })
})

describe('a time with no offset', () => {
  const zone = process.env['TZ']
  beforeAll(() => {
    process.env['TZ'] = 'America/Toronto'
  })
  afterAll(() => {
    if (zone === undefined) delete process.env['TZ']
    else process.env['TZ'] = zone
  })

  it('is in UTC on a server in another zone', async () => {
    expect(new Date('2026-03-01T14:30:00').toISOString()).toBe('2026-03-01T19:30:00.000Z')
    const Placed = event('test.placed', { at: field.time() })
    const load = (at: string) => Placed.shape.load({ at }).at?.toISOString()
    expect(load('2026-03-01T14:30:00')).toBe('2026-03-01T14:30:00.000Z')
    expect(load('2026-03-01 14:30')).toBe('2026-03-01T14:30:00.000Z')
    expect(load('2026-03-01T14:30:00.125')).toBe('2026-03-01T14:30:00.125Z')
    expect(load('2026-03-01T14:30:00-05:00')).toBe('2026-03-01T19:30:00.000Z')
    expect(load('2026-03-01T14:30:00Z')).toBe('2026-03-01T14:30:00.000Z')
    expect(load('2026-03-01')).toBe('2026-03-01T00:00:00.000Z')
    expect(formatTime('2026-03-01T14:30:00')).toBe('2026-03-01T14:30:00.000Z')
    expect(new FixedClock('2026-03-01T14:30:00').now().toISOString()).toBe('2026-03-01T14:30:00.000Z')
    const clock = new FixedClock()
    expect(clock.set('2026-03-01T14:30:00').toISOString()).toBe('2026-03-01T14:30:00.000Z')
    const command = Marked.create({ name: 'a' }, { commandTime: '2026-03-01T14:30:00' })
    expect(new HandlerContext(command).time.toISOString()).toBe('2026-03-01T14:30:00.000Z')
  })
})

describe('an integer field', () => {
  it('refuses text with no number', () => {
    const Count = event('test.count', { count: field.integer() })
    for (const count of ['', '  ', 'x', '1.5']) expect(() => Count.shape.load({ count }), JSON.stringify(count)).toThrow('is not an integer')
    expect(Count.shape.load({ count: '12' }).count).toBe(12)
    expect(Count.shape.load({ count: null }).count).toBeNull()
  })
})

describe('a rejection', () => {
  it('with an empty reason is a rejection', async () => {
    const Refused = event('test.refused', { reason: field.string({ required: true }) })
    const Ask = command('test.ask', { boardId: field.string({ required: true }) }, { idField: 'boardId' })
    const boards = handler({ category: 'board', projection: boardProjection }).handle(Ask, (asked, _board, h) => {
      h.reject(Refused, asked, { reason: '' })
    })
    expect(await handle(boards, Ask.create({ boardId: '1' }))).toMatchObject({ status: 'rejected', reason: '', types: ['test.refused'] })
  })
})
