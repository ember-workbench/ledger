import { DuplicateMessageIdError, ExpectedVersionError } from '../errors.js'
import { jsonCopy, messageCategory, newMessage, causationIdOf, type MessageData, type NewMessage } from '../message-data.js'
import type { Capability, MessageStore, MessageWriter, ReadCategoryOptions } from '../message-store.js'
import { categoryOf, groupMember } from '../stream-name.js'

type Write = [Required<NewMessage>[], string, number | null | undefined]

export function checkExpectedVersion(expected: number | null | undefined, current: number | null, stream: string): void {
  if (expected === null || expected === undefined) return
  const wanted = expected === -1 ? null : expected
  if (wanted !== current) throw new ExpectedVersionError(`The version of ${stream} is ${current}, not ${expected}`)
}

/**
 * A message store in memory. For tests and demos. It keeps the stored form through JSON, as a
 * database does. A transaction stages its writes until it ends: other readers do not see them.
 */
export class MemoryStore implements MessageStore {
  readonly capabilities: readonly Capability[] = ['transaction', 'consumer_groups']
  #streams = new Map<string, MessageData[]>()
  #all: MessageData[] = []
  #byId = new Map<string, MessageData>()
  #globalPosition = 0

  async write(messages: NewMessage[], streamName: string, options: { expectedVersion?: number | null } = {}) {
    return this.#commit([[messages.map(newMessage), streamName, options.expectedVersion]]).get(streamName) ?? -1
  }

  async transaction<T>(fn: (writer: MessageWriter) => Promise<T>): Promise<T> {
    const staged: Write[] = []
    const writer: MessageWriter = {
      write: async (messages, streamName, options = {}) => {
        const write: Write = [messages.map(newMessage), streamName, options.expectedVersion]
        const position = this.#check([...staged, write]).get(streamName) ?? -1
        staged.push(write)
        return position
      },
      readCategory: (category, options) => this.readCategory(category, options),
    }
    const result = await fn(writer)
    this.#commit(staged)
    return result
  }

  async readStream(streamName: string, options: { position?: number; batchSize?: number } = {}) {
    const position = options.position ?? 0
    return (this.#streams.get(streamName) ?? [])
      .filter((message) => message.position >= position)
      .slice(0, options.batchSize ?? 1000)
      .map(copy)
  }

  async readCategory(category: string, options: ReadCategoryOptions = {}) {
    const position = options.position ?? 1
    const { correlation, consumerGroupMember, consumerGroupSize } = options
    return this.#all
      .filter(
        (message) =>
          message.globalPosition >= position &&
          messageCategory(message) === category &&
          (correlation == null || categoryOf(String(message.metadata['correlationStreamName'] ?? '')) === correlation) &&
          (consumerGroupSize == null || groupMember(message.streamName, consumerGroupSize) === consumerGroupMember),
      )
      .slice(0, options.batchSize ?? 1000)
      .map(copy)
  }

  async lastMessage(streamName: string) {
    const stream = this.#streams.get(streamName)
    const last = stream?.[stream.length - 1]
    return last ? copy(last) : null
  }

  async streamVersion(streamName: string) {
    const stream = this.#streams.get(streamName)
    return stream?.length ? stream.length - 1 : null
  }

  async messageById(id: string) {
    const message = this.#byId.get(id)
    return message ? copy(message) : null
  }

  async readByCausation(id: string) {
    return this.#all.filter((message) => causationIdOf(message) === id).map(copy)
  }

  async clear() {
    this.#streams = new Map()
    this.#all = []
    this.#byId = new Map()
    this.#globalPosition = 0
  }

  /** Checks each write against the committed messages and the writes before it. */
  #check(writes: Write[]): Map<string, number> {
    const versions = new Map<string, number | null>()
    const ids = new Set<string>()
    for (const [messages, streamName, expected] of writes) {
      const current = versions.has(streamName) ? (versions.get(streamName) ?? null) : this.#version(streamName)
      checkExpectedVersion(expected, current, streamName)
      for (const message of messages) {
        if (ids.has(message.id) || this.#byId.has(message.id)) {
          throw new DuplicateMessageIdError(`The message ID ${message.id} is already in the message store`)
        }
        ids.add(message.id)
      }
      versions.set(streamName, (current ?? -1) + messages.length)
    }
    return versions as Map<string, number>
  }

  #version(streamName: string): number | null {
    const stream = this.#streams.get(streamName)
    return stream?.length ? stream.length - 1 : null
  }

  #commit(writes: Write[]): Map<string, number> {
    const versions = this.#check(writes)
    const time = new Date()
    for (const [messages, streamName] of writes) {
      const stream = this.#streams.get(streamName) ?? []
      for (const message of messages) {
        this.#globalPosition += 1
        const stored: MessageData = {
          id: message.id,
          type: message.type,
          streamName,
          position: stream.length,
          globalPosition: this.#globalPosition,
          data: jsonCopy(message.data),
          metadata: jsonCopy(message.metadata),
          time,
        }
        stream.push(stored)
        this.#all.push(stored)
        this.#byId.set(stored.id, stored)
      }
      this.#streams.set(streamName, stream)
    }
    return versions
  }
}

const copy = (message: MessageData): MessageData => ({
  ...message,
  data: jsonCopy(message.data),
  metadata: jsonCopy(message.metadata),
  time: new Date(message.time),
})
