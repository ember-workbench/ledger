import type { JsonObject, MessageData, NewMessage } from './message-data.js'

export type Capability = 'transaction' | 'consumer_groups' | 'notify'

export interface ReadCategoryOptions {
  position?: number
  batchSize?: number
  correlation?: string | null
  consumerGroupMember?: number | null
  consumerGroupSize?: number | null
}

/** The operations of a store adapter. The store suite checks them. */
export interface MessageWriter {
  /**
   * Writes messages to one stream. Gives the position of the last message. `expectedVersion`
   * -1 means that the stream must not exist. Throws ExpectedVersionError or
   * DuplicateMessageIdError.
   */
  write(messages: NewMessage[], streamName: string, options?: { expectedVersion?: number | null }): Promise<number>
}

export interface MessageStore extends MessageWriter {
  readonly capabilities: readonly Capability[]
  readStream(streamName: string, options?: { position?: number; batchSize?: number }): Promise<MessageData[]>
  readCategory(category: string, options?: ReadCategoryOptions): Promise<MessageData[]>
  lastMessage(streamName: string): Promise<MessageData | null>
  streamVersion(streamName: string): Promise<number | null>
  messageById(id: string): Promise<MessageData | null>
  readByCausation(id: string): Promise<MessageData[]>
  /** Runs the function in a transaction. The writes of the writer commit together, or none. */
  transaction?<T>(fn: (writer: MessageWriter) => Promise<T>): Promise<T>
  /** Removes each message. For tests. */
  clear?(): Promise<void>
}

export type { JsonObject }
