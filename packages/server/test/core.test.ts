// The parts of the core that the conformance suites do not reach.
import { describe, expect, it } from 'vitest'
import { command, entity, EntityStore, event, field, handler, MemoryStore, projection, toNewMessage } from '../src/index.js'
import { handle } from '../src/testing.js'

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
