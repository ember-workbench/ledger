import { setComponentTemplate } from '@ember/component'
import { registerDestructor } from '@ember/destroyable'
import { on } from '@ember/modifier'
import type Owner from '@ember/owner'
import { trackedObject } from '@ember/reactive/collections'
import { precompileTemplate } from '@ember/template-compilation'
import Component from '@glimmer/component'
import type { LedgerService } from '@ledger-ts/ember'
import LedgerInspector from '@ledger-ts/ember/components/ledger-inspector'
import { type Backend, DemoApi, SERVERS, type ServerKind, startBackend } from '../backend.js'
import type { Demo } from '../demo.js'
import { eq, shortTime } from '../format.js'
import { Poll } from '../poll.js'
import { createState, PAGES, readHash, USERS, writeHash, type AppState } from '../state.js'
import Admin from './admin.js'
import Checkout from './checkout.js'
import RequestsPanel from './requests-panel.js'
import Wallet from './wallet.js'

interface Session {
  key: string
  demo: Demo
}

/**
 * The shell of the demo: the bar with the pages, the user and the server, then the page, the
 * command requests and the inspector. A new server or a new user starts the pages again.
 */
export default class App extends Component<{ Args: { ledger: LedgerService } }> {
  readonly state: AppState = createState(location.hash)
  readonly pages = PAGES
  readonly users = USERS
  readonly servers = SERVERS
  readonly #current: { backend: Backend; session: Session }
  #count = 0

  constructor(owner: Owner, args: { ledger: LedgerService }) {
    super(owner, args)
    const backend = this.#start(this.state.server)
    this.#current = trackedObject({ backend, session: this.#session(backend) })
    if (location.hash !== writeHash(this.state)) history.replaceState(null, '', writeHash(this.state))
    window.addEventListener('hashchange', this.#onHash)
    registerDestructor(this, () => {
      window.removeEventListener('hashchange', this.#onHash)
      void this.#current.backend.stop()
    })
  }

  readonly clock = new Poll(this, () => this.#current.session.demo.api.clock(), 2000)

  get sessions(): Session[] {
    return [this.#current.session]
  }

  get server() {
    return this.#current.backend.choice
  }

  get isAdmin(): boolean {
    return this.state.user === 'admin'
  }

  href = (page: string): string => writeHash({ ...this.state, page: page as AppState['page'] })

  chooseUser = (event: Event): void => {
    location.hash = writeHash({ ...this.state, user: (event.target as HTMLSelectElement).value })
  }

  chooseServer = (event: Event): void => {
    location.hash = writeHash({ ...this.state, server: (event.target as HTMLSelectElement).value as ServerKind })
  }

  #start(server: ServerKind): Backend {
    const backend = startBackend(server, () => this.state.user)
    this.args.ledger.configure({
      baseUrl: `${backend.origin}/ledger`,
      scribeUrl: `${backend.origin}/scribe`,
      fetch: backend.fetch,
      topics: backend.topics,
      waitMs: 10_000,
    })
    return backend
  }

  #session(backend: Backend): Session {
    this.#count += 1
    return { key: String(this.#count), demo: { state: this.state, ledger: this.args.ledger, api: new DemoApi(backend), backend } }
  }

  #onHash = (): void => {
    const next = readHash(location.hash)
    const newServer = next.server !== this.state.server
    const newUser = next.user !== this.state.user
    if (next.page !== this.state.page) this.state.page = next.page
    if (newUser) this.state.user = next.user
    if (newServer) {
      this.state.server = next.server
      void this.#current.backend.stop()
      this.#current.backend = this.#start(next.server)
    }
    if (newServer || newUser) this.#current.session = this.#session(this.#current.backend)
    void this.clock.reload()
  }
}

setComponentTemplate(
  precompileTemplate(
    `<header class="bar">
  <a class="brand" href={{this.href "wallet"}}>Ledger <span>demo</span></a>
  <nav aria-label="Pages">
    {{#each this.pages as |item|}}
      <a href={{this.href item.page}} aria-current={{if (eq item.page this.state.page) "page"}}>{{item.label}}</a>
    {{/each}}
  </nav>
  <div class="controls">
    <label>User
      <select {{on "change" this.chooseUser}} data-test-user>
        {{#each this.users as |user|}}<option value={{user.id}} selected={{eq user.id this.state.user}}>{{user.label}}</option>{{/each}}
      </select>
    </label>
    <label>Server
      <select {{on "change" this.chooseServer}} data-test-server>
        {{#each this.servers as |server|}}<option value={{server.kind}} selected={{eq server.kind this.state.server}}>{{server.label}}</option>{{/each}}
      </select>
    </label>
    <span class="clock" title="The time of the demo">{{shortTime this.clock.value}} UTC</span>
  </div>
</header>
{{#if this.server.start}}
  <p class="note">This page sends its requests to <code>{{this.server.origin}}</code>. Start the server with <code>{{this.server.start}}</code>. The demo servers have no Dovetail, so the client polls the result of an async command.</p>
{{/if}}
{{#if this.clock.error}}
  <p class="note note--error" role="alert">The server did not answer: {{this.clock.error}}</p>
{{/if}}
<div class="layout">
  <main>
    {{#each this.sessions key="key" as |session|}}
      {{#if (eq this.state.page "wallet")}}<Wallet @demo={{session.demo}} />{{/if}}
      {{#if (eq this.state.page "checkout")}}<Checkout @demo={{session.demo}} />{{/if}}
      {{#if (eq this.state.page "admin")}}<Admin @demo={{session.demo}} />{{/if}}
    {{/each}}
  </main>
  <aside>
    <RequestsPanel />
    <section class="inspector" aria-labelledby="inspector-title">
      <h2 id="inspector-title">Inspector</h2>
      {{#if this.isAdmin}}
        <p class="muted">The streams of the entities on this page. Choose a message to see the entity after it.</p>
        <LedgerInspector />
      {{else}}
        <p class="muted">The inspector reads the raw streams, so only the admin can use it. Choose the user Admin to see it.</p>
      {{/if}}
    </section>
  </aside>
</div>`,
    { strictMode: true, scope: () => ({ on, eq, shortTime, Wallet, Checkout, Admin, RequestsPanel, LedgerInspector }) },
  ),
  App,
)
