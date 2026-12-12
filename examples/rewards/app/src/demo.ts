import type { LedgerService } from '@ledger-ts/ember'
import type { Backend, DemoApi } from './backend.js'
import type { AppState } from './state.js'

/** What a page gets: the state, the ledger service, the demo routes and the server. */
export interface Demo {
  readonly state: AppState
  readonly ledger: LedgerService
  readonly api: DemoApi
  readonly backend: Backend
}

/** The text of an error of a read. */
export function errorText(error: unknown): string {
  const status = (error as { status?: number } | null)?.status
  if (status === 403) return 'This user cannot read this account. The policy of the presenter said no (403).'
  if (error instanceof TypeError) return 'The server did not answer. Is it running?'
  return error instanceof Error ? error.message : String(error)
}
