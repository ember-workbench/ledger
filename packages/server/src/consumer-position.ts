import { ConfigurationError, ExpectedVersionError } from './errors.js'
import type { JsonObject, MessageData } from './message-data.js'
import type { MessageStore, MessageWriter } from './message-store.js'
import { positionStream } from './stream-name.js'

export const POSITION_TYPE = 'ledger.position'

/** The start of a group: its members read after `position`. `version` is its place in the shared stream. */
interface GroupStart {
  position: number
  version: number
}

const positionOf = (message: MessageData): number => Number(message.data['position'])

/** The size of the group that a position in the shared stream starts. Null: a consumer with no group wrote it. */
const groupSizeOf = (message: MessageData): number | null =>
  message.data['groupSize'] === undefined ? null : Number(message.data['groupSize'])

/**
 * The size of a group, or 1 for a consumer with no group. A member that the group does not have
 * reads no message, or leaves the messages of a member with no consumer. Nothing else shows it, so
 * it is an error.
 */
function checkedSize(member: number | null, size: number | null): number {
  const count = size ?? 1
  if (!Number.isInteger(count) || count < 1) throw new ConfigurationError(`The size of a group is a whole number of 1 or more, not ${size}`)
  const isMember = member === null ? count === 1 : Number.isInteger(member) && member >= 0 && member < count
  if (isMember) return count
  if (member === null || size === null) throw new ConfigurationError('Give the member and the size of the group together')
  throw new ConfigurationError(`A group of ${size} has no member ${member}: the members are from 0 to ${count - 1}`)
}

/**
 * The position of a consumer in the message store. "The positions of a consumer" in
 * conformance/README.md has the rules, which are the same in each language:
 *
 * - A consumer with no group keeps its position in the shared stream, `<category>:position-<name>`.
 * - A member of a group keeps its position in its own stream, `<shared stream>+<member>of<size>`.
 *   The shared stream then has the start of the group: a position with a `groupSize`.
 * - When the group changes, the new consumers start at the lowest position of the old ones, so no
 *   message is lost. A consumer can get a message again.
 */
export class ConsumerPosition {
  /** The stream that has the position of this consumer. */
  readonly stream: string
  readonly #store: MessageStore
  readonly #size: number
  readonly #streamOf: (member: number, size: number) => string
  #start: GroupStart | null = null

  constructor(store: MessageStore, category: string, name: string, group: { member: number | null; size: number | null }) {
    this.#store = store
    this.#size = checkedSize(group.member, group.size)
    this.#streamOf = (member, size) => positionStream(category, name, { member, size })
    this.stream = this.#streamOf(group.member ?? 0, this.#size)
  }

  get #shared(): string {
    return this.#streamOf(0, 1)
  }

  /** The global position of the last message that the consumer handled, or zero. On its first read, a member writes where it starts. */
  async read(): Promise<number> {
    const shared = await this.#store.lastMessage(this.#shared)
    if (this.#size > 1) return this.#readMember(shared)
    if (!shared) return 0
    if ((groupSizeOf(shared) ?? 1) === 1) return positionOf(shared)
    const position = await this.#lowest(shared)
    await this.write(position)
    return position
  }

  async write(position: number, writer: MessageWriter = this.#store): Promise<void> {
    await writer.write([this.#message(this.#start ? { position, groupStart: this.#start.version } : { position })], this.stream)
  }

  /** Moves a member of a group. With no group, moves each consumer with the name, in a group of each size. */
  async move(position: number, writer: MessageWriter): Promise<void> {
    if (this.#size === 1) {
      await writer.write([this.#message({ position, groupSize: 1 })], this.stream)
      return
    }
    await this.read()
    await this.write(position, writer)
  }

  async #readMember(shared: MessageData | null): Promise<number> {
    const start = this.#startToFollow(shared) ?? (await this.#startGroup(shared))
    if (!start) return this.read()
    this.#start = start
    const own = await this.#store.lastMessage(this.stream)
    if (own?.data['groupStart'] === start.version) return positionOf(own)
    await this.write(start.position)
    return start.position
  }

  /**
   * The start that this member follows, or null when it must start the group. A member that runs
   * does not follow a consumer with no group, a group of another size or a host of Ledger 0.1:
   * they run at the same time only during a deploy.
   */
  #startToFollow(shared: MessageData | null): GroupStart | null {
    if (!shared) return null
    const size = groupSizeOf(shared)
    if (size === this.#size) return { position: positionOf(shared), version: shared.position }
    return size === 1 ? null : this.#start
  }

  /** Writes the start of the group. Gives null when another member wrote to the shared stream first. */
  async #startGroup(shared: MessageData | null): Promise<GroupStart | null> {
    const position = shared ? await this.#lowest(shared) : 0
    const start = this.#message({ position, groupSize: this.#size })
    try {
      const version = await this.#store.write([start], this.#shared, { expectedVersion: shared ? shared.position : -1 })
      this.#tell(position, shared !== null && groupSizeOf(shared) === null)
      return { position, version }
    } catch (error) {
      if (error instanceof ExpectedVersionError) return null
      throw error
    }
  }

  /** The lowest position of the consumers that used the shared stream before: each of them handled its messages up to it. */
  async #lowest(shared: MessageData): Promise<number> {
    const size = groupSizeOf(shared)
    const positions = size === null ? [positionOf(shared)] : []
    for (let member = 0; member < (size ?? this.#size); member += 1) {
      const last = await this.#store.lastMessage(this.#streamOf(member, size ?? this.#size))
      // A member with no position since the start of its group is at the start.
      const started = last !== null && (size === null || last.data['groupStart'] === shared.position)
      positions.push(positionOf(started ? last : shared))
    }
    return Math.min(...positions)
  }

  #message(data: JsonObject) {
    return { type: POSITION_TYPE, data }
  }

  /** Writes one line to the log for each start: the members can get messages again after it. */
  #tell(position: number, canHaveLost: boolean): void {
    const lost =
      ' If a group of Ledger 0.1 wrote that position, its members can have lost messages before it: ' +
      'see "Upgrade a group of Ledger 0.1" in docs/views-and-processes.md'
    console.warn(`[ledger] the group of ${this.#size} starts after position ${position} of ${this.#shared}.${canHaveLost ? lost : ''}`)
  }
}
