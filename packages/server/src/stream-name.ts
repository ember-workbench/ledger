import { createHash } from 'node:crypto'

/**
 * Stream names follow Message DB: `<category>-<id>`. A category can have types after a colon:
 * `account:command-123`. The cardinal ID is the part of the ID before the first `+`.
 */
export function streamName(category: string, id: string, type?: string): string {
  const full = type ? `${category}${category.includes(':') ? '+' : ':'}${type}` : category
  return `${full}-${id}`
}

export function categoryOf(stream: string): string {
  const index = stream.indexOf('-')
  return index === -1 ? stream : stream.slice(0, index)
}

export function idOf(stream: string): string | null {
  const index = stream.indexOf('-')
  return index === -1 ? null : stream.slice(index + 1)
}

export function cardinalIdOf(stream: string): string | null {
  const id = idOf(stream)
  return id === null ? null : (id.split('+', 1)[0] ?? id)
}

/** The category with no types: `account:command` gives `account`. */
export function entityCategory(category: string): string {
  return category.split(':', 1)[0] ?? category
}

export const commandStream = (category: string, id: string): string => streamName(category, id, 'command')

export const snapshotStream = (category: string, id: string): string => streamName(category, id, 'snapshot')

/**
 * The stream of the position of a consumer: `account:position-balances`. Each member of a group
 * has its own stream: `account:position-balances+0of2`. A group of one is a consumer with no group.
 */
export function positionStream(category: string, name: string, group: { member: number; size: number } = { member: 0, size: 1 }): string {
  return streamName(category, group.size > 1 ? `${name}+${group.member}of${group.size}` : name, 'position')
}

/**
 * The hash_64 function of Message DB: the first 8 bytes of the MD5 of the value, as a signed
 * 64-bit big-endian integer.
 */
export function groupHash(value: string): bigint {
  const digest = createHash('md5').update(value, 'utf8').digest()
  return digest.readBigInt64BE(0)
}

export function groupMember(stream: string, size: number): number {
  const hash = groupHash(cardinalIdOf(stream) ?? '')
  const positive = hash < 0n ? -hash : hash
  return Number(positive % BigInt(size))
}
