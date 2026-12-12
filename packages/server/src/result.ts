import type { MessageData } from './message-data.js'

export type ResultStatus = 'accepted' | 'rejected' | 'pending' | 'unfinished' | 'not_found'

/**
 * The result of one command. `unfinished`: direct mode, the handling did not finish in the
 * request, and a consumer finishes it.
 */
export interface Result {
  commandId: string
  status: ResultStatus
  events: MessageData[]
  reason: string | null
  replayed: boolean
  attempts: number
}

export const newResult = (commandId: string, status: ResultStatus, values: Partial<Result> = {}): Result => ({
  commandId,
  status,
  events: [],
  reason: null,
  replayed: false,
  attempts: 0,
  ...values,
})

/** The form for the wire and for topics: camelCase keys, positions as strings. */
export function resultJson(result: Result): Record<string, unknown> {
  return {
    commandId: result.commandId,
    status: result.status,
    reason: result.reason,
    replayed: result.replayed,
    events: result.events.map((event) => ({
      id: event.id,
      type: event.type,
      streamName: event.streamName,
      position: String(event.position),
      globalPosition: String(event.globalPosition),
      data: event.data,
    })),
  }
}
