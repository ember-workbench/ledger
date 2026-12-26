// How a runner reads the values of a step, and compares them with the result.
import { randomBytes, randomUUID } from 'node:crypto'
import type { MessageData } from '../message-data.js'

/** A step did not give the expected value. */
export class ConformanceFailure extends Error {
  override name = 'ConformanceFailure'
}

const TOKEN = /\$(cat|id)\.([a-z0-9_]+)/g

/** Replaces $cat.<name>, $id.<name> and $n in each string of a value. */
export function substitute(value: unknown, vars: Map<string, string>, index?: number): any {
  if (typeof value === 'string') {
    const text = index === undefined ? value : value.replace(/\$n(?![a-z])/g, String(index))
    return text.replace(TOKEN, (_match, kind: string, name: string) => {
      const key = `${kind}.${name}`
      if (!vars.has(key)) vars.set(key, kind === 'cat' ? `test${randomBytes(5).toString('hex')}` : randomUUID())
      return vars.get(key) as string
    })
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, vars, index))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, vars, index)]))
  }
  return value
}

/** Partial matching: each key of an expected object must match. Lists must have equal lengths. */
export function mismatch(expected: unknown, actual: unknown, path = 'value'): string | null {
  const here = mismatchHere(expected, actual, path)
  if (here) return here
  for (const [childPath, item, value] of children(expected, actual, path)) {
    const problem = mismatch(item, value, childPath)
    if (problem) return problem
  }
  return null
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** The mismatch of a value itself, not of the values in it. */
function mismatchHere(expected: unknown, actual: unknown, path: string): string | null {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path}: expected a list, got ${show(actual)}`
    if (expected.length === actual.length) return null
    return `${path}: expected ${expected.length} items, got ${actual.length}: ${show(actual)}`
  }
  if (isObject(expected)) return isObject(actual) ? null : `${path}: expected an object, got ${show(actual)}`
  return expected === actual ? null : `${path}: expected ${show(expected)}, got ${show(actual)}`
}

/** The path, the expected value and the actual value of each item of a list or an object. */
function* children(expected: unknown, actual: any, path: string): Generator<[string, unknown, unknown]> {
  if (Array.isArray(expected)) {
    for (const [index, item] of expected.entries()) yield [`${path}[${index}]`, item, actual[index]]
  } else if (isObject(expected)) {
    for (const [key, item] of Object.entries(expected)) yield [`${path}.${key}`, item, actual[key]]
  }
}

const show = (value: unknown) => JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item))

export function check(expected: unknown, actual: unknown, label: string): void {
  const problem = mismatch(expected, actual, label)
  if (problem) throw new ConformanceFailure(problem)
}

export const messageHash = (message: MessageData | null) =>
  message && {
    id: message.id,
    type: message.type,
    stream_name: message.streamName,
    position: message.position,
    global_position: message.globalPosition,
    data: message.data,
    metadata: message.metadata,
    time: message.time,
  }
