// The demo app. It renders one component into the page, with no router: the hash of the URL
// keeps the page, the user and the server (state.ts).
import './shims/globals.js'
import '@ember/application'
import { renderComponent } from '@ember/renderer'
import { LedgerService } from '@ledger-ts/ember'
import App from './components/app.js'
import './styles.css'

const ledger = LedgerService.create()

/** The owner of the components. `<LedgerInspector>` and `entity()` look up the ledger service here. */
const owner = {
  lookup(name: string): unknown {
    return name === 'service:ledger' ? ledger : undefined
  },
}

renderComponent(App, { into: document.getElementById('app')!, owner, args: { ledger } })
