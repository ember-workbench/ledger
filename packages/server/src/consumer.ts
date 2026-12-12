import type { MessageData } from './message-data.js'
import type { MessageStore, MessageWriter } from './message-store.js'
import { streamName } from './stream-name.js'

export const POSITION_TYPE = 'ledger.position'

export interface ConsumerOptions {
  messageStore: MessageStore
  category: string
  name?: string
  batchSize?: number
  positionInterval?: number
  groupMember?: number | null
  groupSize?: number | null
  /** Reads only the messages with a `correlationStreamName` of this category. */
  correlation?: string | null
}

/**
 * Reads one category in global position order, from its last position, and gives each message to
 * a function. It keeps its position in the stream `<category>:position-<name>`
 * (`account:command+position-<name>` for a category with types). When the function gives
 * `unfinished`, the consumer stops before that message, so the next run gives it again.
 */
export class Consumer {
  readonly messageStore: MessageStore
  readonly category: string
  readonly name: string
  readonly batchSize: number
  readonly positionInterval: number
  readonly groupMember: number | null
  readonly groupSize: number | null
  readonly correlation: string | null

  constructor(options: ConsumerOptions) {
    this.messageStore = options.messageStore
    this.category = options.category
    this.name = options.name ?? 'default'
    this.batchSize = options.batchSize ?? 100
    this.positionInterval = options.positionInterval ?? 100
    this.groupMember = options.groupMember ?? null
    this.groupSize = options.groupSize ?? null
    this.correlation = options.correlation ?? null
  }

  get positionStream(): string {
    return streamName(this.category, this.name, 'position')
  }

  /** The global position of the next message to read. */
  async position(): Promise<number> {
    const last = await this.messageStore.lastMessage(this.positionStream)
    return last ? Number(last.data['position']) + 1 : 1
  }

  /** Reads until there are no new messages. Gives a count for each outcome of the function. */
  async runOnce(fn: (message: MessageData) => Promise<string>): Promise<Record<string, number>> {
    const counts: Record<string, number> = {}
    let next = await this.position()
    let sinceWrite = 0
    for (;;) {
      const batch = await this.messageStore.readCategory(this.category, {
        position: next,
        batchSize: this.batchSize,
        correlation: this.correlation,
        consumerGroupMember: this.groupMember,
        consumerGroupSize: this.groupSize,
      })
      for (const message of batch) {
        const outcome = await fn(message)
        counts[outcome] = (counts[outcome] ?? 0) + 1
        if (outcome === 'unfinished') {
          if (sinceWrite > 0) await this.#writePosition(next - 1)
          return counts
        }
        next = message.globalPosition + 1
        sinceWrite += 1
        if (sinceWrite >= this.positionInterval) {
          await this.#writePosition(message.globalPosition)
          sinceWrite = 0
        }
      }
      if (batch.length < this.batchSize) break
    }
    if (sinceWrite > 0) await this.#writePosition(next - 1)
    return counts
  }

  /**
   * Moves the consumer to a position: the next read starts after `globalPosition`. Zero reads the
   * category again from the start. `writer` writes the position in a transaction.
   */
  async seek(globalPosition: number, writer: MessageWriter = this.messageStore): Promise<void> {
    await writer.write([{ type: POSITION_TYPE, data: { position: globalPosition } }], this.positionStream)
  }

  async #writePosition(globalPosition: number): Promise<void> {
    await this.messageStore.write([{ type: POSITION_TYPE, data: { position: globalPosition } }], this.positionStream)
  }
}
