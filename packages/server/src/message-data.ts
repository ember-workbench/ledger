import { randomUUID } from 'node:crypto'
import { categoryOf } from './stream-name.js'

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
export type JsonObject = Record<string, unknown>

/** A message in its stored form. Keys of data and metadata are camelCase. */
export interface MessageData {
  id: string
  type: string
  streamName: string
  position: number
  globalPosition: number
  data: JsonObject
  metadata: JsonObject
  time: Date
}

/** A message to write. */
export interface NewMessage {
  id?: string
  type: string
  data?: JsonObject
  metadata?: JsonObject
}

export function newMessage(message: NewMessage): Required<NewMessage> {
  return { id: message.id ?? randomUUID(), type: message.type, data: message.data ?? {}, metadata: message.metadata ?? {} }
}

export const schemaVersionOf = (message: MessageData): number => Number(message.metadata['schemaVersion'] ?? 1)

export const causationIdOf = (message: { metadata: JsonObject }): string | null =>
  (message.metadata['causationMessageId'] as string | undefined) ?? null

export const messageCategory = (message: MessageData): string => categoryOf(message.streamName)

/** A deep copy through JSON, as a database stores it. */
export function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? {})) as T
}
