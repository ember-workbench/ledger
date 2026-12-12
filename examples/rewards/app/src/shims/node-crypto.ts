// The parts of node:crypto that @ledger-ts/server and @scribe-ts/server use, for the browser:
// SHA-1 (the UUID v5 of the IDs), MD5 (the hash of a stream name) and randomUUID. The tests
// compare the hashes with node:crypto (../../test/shims.test.ts).
import { Buffer } from 'buffer'

const rotate = (value: number, count: number): number => (value << count) | (value >>> (32 - count))

/** The message with the padding of SHA-1 and MD5: 0x80, zeros, and the length in bits. */
function pad(bytes: Uint8Array, littleEndian: boolean): DataView {
  const blocks = ((bytes.length + 8) >> 6) + 1
  const padded = new Uint8Array(blocks * 64)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  const bits = bytes.length * 8
  const low = bits >>> 0
  const high = Math.floor(bits / 2 ** 32)
  if (littleEndian) {
    view.setUint32(padded.length - 8, low, true)
    view.setUint32(padded.length - 4, high, true)
  } else {
    view.setUint32(padded.length - 8, high)
    view.setUint32(padded.length - 4, low)
  }
  return view
}

export function sha1(bytes: Uint8Array): Uint8Array {
  const view = pad(bytes, false)
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]
  const w = new Uint32Array(80)
  for (let block = 0; block < view.byteLength; block += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(block + i * 4)
    for (let i = 16; i < 80; i += 1) w[i] = rotate(w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!, 1)
    let [a, b, c, d, e] = h as [number, number, number, number, number]
    for (let i = 0; i < 80; i += 1) {
      const [f, k] =
        i < 20
          ? [(b & c) | (~b & d), 0x5a827999]
          : i < 40
            ? [b ^ c ^ d, 0x6ed9eba1]
            : i < 60
              ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
              : [b ^ c ^ d, 0xca62c1d6]
      const next = (rotate(a, 5) + f + e + k + w[i]!) >>> 0
      e = d
      d = c
      c = rotate(b, 30) >>> 0
      b = a
      a = next
    }
    h[0] = (h[0]! + a) >>> 0
    h[1] = (h[1]! + b) >>> 0
    h[2] = (h[2]! + c) >>> 0
    h[3] = (h[3]! + d) >>> 0
    h[4] = (h[4]! + e) >>> 0
  }
  const out = new DataView(new ArrayBuffer(20))
  h.forEach((value, index) => out.setUint32(index * 4, value))
  return new Uint8Array(out.buffer)
}

const SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
const CONSTANTS = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0)

export function md5(bytes: Uint8Array): Uint8Array {
  const view = pad(bytes, true)
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]
  const m = new Uint32Array(16)
  for (let block = 0; block < view.byteLength; block += 64) {
    for (let i = 0; i < 16; i += 1) m[i] = view.getUint32(block + i * 4, true)
    let [a, b, c, d] = h as [number, number, number, number]
    for (let i = 0; i < 64; i += 1) {
      const round = i >> 4
      const [f, g] =
        round === 0
          ? [(b & c) | (~b & d), i]
          : round === 1
            ? [(d & b) | (~d & c), (5 * i + 1) % 16]
            : round === 2
              ? [b ^ c ^ d, (3 * i + 5) % 16]
              : [c ^ (b | ~d), (7 * i) % 16]
      const sum = (f + a + CONSTANTS[i]! + m[g]!) >>> 0
      a = d
      d = c
      c = b
      b = (b + rotate(sum, SHIFTS[round * 4 + (i % 4)]!)) >>> 0
    }
    h[0] = (h[0]! + a) >>> 0
    h[1] = (h[1]! + b) >>> 0
    h[2] = (h[2]! + c) >>> 0
    h[3] = (h[3]! + d) >>> 0
  }
  const out = new DataView(new ArrayBuffer(16))
  h.forEach((value, index) => out.setUint32(index * 4, value, true))
  return new Uint8Array(out.buffer)
}

type Data = string | Uint8Array
type Encoding = 'hex' | 'base64' | 'base64url'

class Hash {
  readonly #algorithm: (bytes: Uint8Array) => Uint8Array
  readonly #parts: Uint8Array[] = []

  constructor(algorithm: (bytes: Uint8Array) => Uint8Array) {
    this.#algorithm = algorithm
  }

  update(data: Data, encoding?: 'utf8'): this {
    this.#parts.push(typeof data === 'string' ? Buffer.from(data, encoding ?? 'utf8') : data)
    return this
  }

  digest(): Buffer
  digest(encoding: Encoding): string
  digest(encoding?: Encoding): Buffer | string {
    const result = Buffer.from(this.#algorithm(Buffer.concat(this.#parts)))
    return encoding ? result.toString(encoding) : result
  }
}

export function createHash(algorithm: string): Hash {
  if (algorithm === 'sha1') return new Hash(sha1)
  if (algorithm === 'md5') return new Hash(md5)
  throw new Error(`The browser shim of node:crypto has no ${algorithm} hash`)
}

/** Scribe uses HMAC only to make search keys. The demo has no search. */
export function createHmac(): never {
  throw new Error('The browser shim of node:crypto has no HMAC')
}

export const randomUUID = (): string => globalThis.crypto.randomUUID()

export default { createHash, createHmac, randomUUID }
