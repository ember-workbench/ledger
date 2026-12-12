// The state of the app: the page, the user and the server. The hash of the URL keeps them, so a
// reload or a link opens the same view: #/wallet?user=ada&server=page
import { trackedObject } from '@ember/reactive/collections'
import type { ServerKind } from './backend.js'
import { accountOf } from './commands.js'

export type Page = 'wallet' | 'checkout' | 'admin'
export const PAGES: { page: Page; label: string }[] = [
  { page: 'wallet', label: 'Wallet' },
  { page: 'checkout', label: 'Checkout' },
  { page: 'admin', label: 'Admin' },
]
export const USERS = [
  { id: 'ada', label: 'Ada (member)' },
  { id: 'ben', label: 'Ben (member)' },
  { id: 'admin', label: 'Admin' },
]

export interface AppState {
  page: Page
  user: string
  server: ServerKind
  /** The account that the admin works on. */
  account: string
  /** Changes for each new server or user: the pages start again. */
  session: number
}

const PAGE_NAMES = new Set<string>(PAGES.map((item) => item.page))
const SERVER_NAMES = new Set<string>(['page', 'rails', 'django', 'node'])
const USER_NAMES = new Set<string>(USERS.map((item) => item.id))

export function readHash(hash: string): Pick<AppState, 'page' | 'user' | 'server'> {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?')
  const params = new URLSearchParams(query)
  const user = params.get('user') ?? ''
  const server = params.get('server') ?? ''
  return {
    page: PAGE_NAMES.has(path) ? (path as Page) : 'wallet',
    user: USER_NAMES.has(user) ? user : 'ada',
    server: SERVER_NAMES.has(server) ? (server as ServerKind) : 'page',
  }
}

export const writeHash = (state: Pick<AppState, 'page' | 'user' | 'server'>): string =>
  `#/${state.page}?user=${state.user}&server=${state.server}`

export function createState(hash: string): AppState {
  return trackedObject<AppState>({ ...readHash(hash), account: accountOf('ada'), session: 1 })
}

/** The account of the pages: the account of the member, or the account that the admin chose. */
export const accountFor = (state: AppState): string => (state.user === 'admin' ? state.account : accountOf(state.user))
