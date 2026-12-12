/** A `fetch` that takes one `Request`, as the Scribe commands client does. */
export type RequestFetch = (request: Request) => Promise<Response>

export type ResultStatus = 'accepted' | 'rejected' | 'pending' | 'unfinished'

/** One event of a result, in the stored form. Positions are strings. */
export interface LedgerEvent<D = Record<string, unknown>> {
  id: string
  type: string
  streamName: string
  position: string
  globalPosition: string
  data: D
}

/**
 * The result of a command. `pending`: an async command that the server did not handle before the
 * time limit. `unfinished`: a direct command that a consumer finishes. The app can read the
 * result later with `client.result(commandId)`.
 */
export interface LedgerResult<Reason extends string = string> {
  commandId: string
  status: ResultStatus
  accepted: boolean
  rejected: boolean
  /** True for `pending` and `unfinished`: the result can still change. */
  waiting: boolean
  /** The reason of a rejection, or null. */
  reason: Reason | null
  events: LedgerEvent[]
  /** True when the server gave the result of an earlier request with the same client ID. */
  replayed: boolean
  topic: string
  location: string
}

/** The value of a presenter for one entity. */
export interface PresenterValue<D> {
  name: string
  id: string
  streamName: string
  /** The version of the entity stream, as a string. Null: the stream has no events. */
  version: string | null
  data: D
}

declare const ARGS: unique symbol
declare const CONTEXT: unique symbol
declare const REASON: unique symbol
declare const DATA: unique symbol

/** A command type and the types of its arguments, context and rejection reasons. */
export interface CommandRef<Args = Record<string, unknown>, Context = Record<string, string>, Reason extends string = string> {
  readonly type: string
  readonly [ARGS]?: Args
  readonly [CONTEXT]?: Context
  readonly [REASON]?: Reason
}

/** A presenter name, the category of its entities and the type of its data. */
export interface PresenterRef<D = Record<string, unknown>> {
  readonly name: string
  readonly category: string
  readonly [DATA]?: D
}

export type ArgsOf<C> = C extends CommandRef<infer A, any, any> ? A : never
export type ContextOf<C> = C extends CommandRef<any, infer X, any> ? X : never
export type ReasonOf<C> = C extends CommandRef<any, any, infer R> ? R : never
export type DataOf<P> = P extends PresenterRef<infer D> ? D : never

export const commandRef = <Args = Record<string, unknown>, Context = Record<string, string>, Reason extends string = string>(
  type: string,
): CommandRef<Args, Context, Reason> => ({ type })

export const presenterRef = <D = Record<string, unknown>>(name: string, category: string): PresenterRef<D> => ({ name, category })

export const commandTopic = (commandId: string): string => `ledger.command.${commandId}`
export const entityTopic = (streamName: string): string => `ledger.entity.${streamName}`
export const streamNameOf = (presenter: PresenterRef<any>, id: string): string => `${presenter.category}-${id}`

/** The data of the first event of `type` in a result, or null. */
export function eventData<M, K extends keyof M & string>(result: LedgerResult, type: K): M[K] | null {
  const event = result.events.find((candidate) => candidate.type === type)
  return event ? (event.data as M[K]) : null
}

/** One message, as the inspect routes give it. Positions are strings. */
export interface InspectedMessage {
  id: string
  type: string
  streamName: string
  position: string
  globalPosition: string
  time: string | null
  data: Record<string, unknown>
  metadata: Record<string, unknown>
}

/** The entity of a stream after one message. */
export interface InspectedEntity {
  position: string
  type: string
  entity: Record<string, unknown>
}

export interface InspectedStream {
  streamName: string
  messages: InspectedMessage[]
  /** Null when the stream is not the stream of an entity, for example a command stream. */
  entities: InspectedEntity[] | null
}

export interface InspectedCategory {
  category: string
  streams: { streamName: string; version: string; type: string; time: string | null }[]
}
