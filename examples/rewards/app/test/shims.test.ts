// The browser shims of the app give the same answers as Node.
import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AsyncLocalStorage } from '../src/shims/async-hooks.js'
import { createHash, md5, sha1 } from '../src/shims/node-crypto.js'

const inputs = (): Uint8Array[] => {
  const list: Uint8Array[] = []
  for (let length = 0; length <= 200; length += 1) {
    const bytes = new Uint8Array(length)
    for (let i = 0; i < length; i += 1) bytes[i] = (i * 31 + length * 7) & 0xff
    list.push(bytes)
  }
  list.push(new Uint8Array(70_000).fill(0xab))
  return list
}

describe('the node:crypto shim', () => {
  it('gives the SHA-1 of Node for each length', () => {
    for (const bytes of inputs()) {
      expect(Buffer.from(sha1(bytes)).toString('hex')).toBe(nodeCrypto.createHash('sha1').update(bytes).digest('hex'))
    }
  })

  it('gives the MD5 of Node for each length', () => {
    for (const bytes of inputs()) {
      expect(Buffer.from(md5(bytes)).toString('hex')).toBe(nodeCrypto.createHash('md5').update(bytes).digest('hex'))
    }
  })

  it('hashes the parts of update() in order, and text as UTF-8', () => {
    const ours = createHash('sha1')
      .update(new Uint8Array([1, 2, 3]))
      .update('points-ä+café', 'utf8')
      .digest()
    const node = nodeCrypto
      .createHash('sha1')
      .update(new Uint8Array([1, 2, 3]))
      .update('points-ä+café', 'utf8')
      .digest()
    expect(ours.toString('hex')).toBe(node.toString('hex'))
    expect(createHash('md5').update('pointsAccount-ada+cafe').digest().readBigInt64BE(0)).toBe(
      nodeCrypto.createHash('md5').update('pointsAccount-ada+cafe').digest().readBigInt64BE(0),
    )
  })

  it('has no other hash', () => {
    expect(() => createHash('sha256')).toThrow(/sha256/)
  })
})

describe('the async_hooks shim', () => {
  it('keeps the store until the promise of run ends', async () => {
    const storage = new AsyncLocalStorage<{ id: string }>()
    let seen: string | undefined
    const done = storage.run({ id: 'a' }, async () => {
      await Promise.resolve()
      seen = storage.getStore()?.id
    })
    expect(storage.getStore()?.id).toBe('a')
    await done
    expect(seen).toBe('a')
    expect(storage.getStore()).toBeUndefined()
  })

  it('restores the store after a sync function and after an error', () => {
    const storage = new AsyncLocalStorage<string>()
    expect(storage.run('a', () => storage.getStore())).toBe('a')
    expect(() =>
      storage.run('b', () => {
        throw new Error('no')
      }),
    ).toThrow('no')
    expect(storage.getStore()).toBeUndefined()
  })
})
