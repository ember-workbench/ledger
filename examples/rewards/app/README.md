# The demo app

The Ember client of the rewards registry. It sends commands through Scribe, waits for the result
of an async command, and shows the entities, the views and the streams. It is an example. It is
not part of the packages.

```sh
# From the root of the repository
pnpm install
pnpm --filter rewards-demo-app dev       # http://localhost:5173
pnpm --filter rewards-demo-app build     # dist/, a static site
```

## The pages

| Page     | User   | Shows                                                                                           |
| -------- | ------ | ----------------------------------------------------------------------------------------------- |
| Wallet   | Member | The account (`points_account` presenter), a redeem form, the `rewards_statement` view           |
| Checkout | Member | A card payment (`points.earn`, async), a payment with points (a hold, then capture or release) |
| Admin    | Admin  | The accounts, the commands of support, a transfer, the clock, an expiry example and the `rewards_liability` view |

Each page shows the last command: its result, its events and its client ID. Two buttons send the
command again:

- **With the same client ID.** Scribe has the client ID, so it gives the first answer again
  (`200`). Nothing runs again.
- **With a new client ID.** The command runs again, and the domain decides. A second earn for the
  same order is rejected with `duplicate_reference`: the order ID is the reservation key.

The panel at the side shows each command request and its HTTP status. For the admin, the
`<LedgerInspector>` of `@ledger-ts/ember` shows the stream of the account on the page, and the
entity after each message.

The bar has two choices:

- **User.** `ada` and `ben` are members, and `admin` is the admin. The app sends the user in the
  `X-Demo-User` header. The demo has no sign-in.
- **Server.** The default is the Node demo server in the page: the demo works with no server, and
  the in-memory topics give the results at once, as Dovetail does. The other choices are the demo
  servers of the repository on localhost: Rails on port 3000, Django on 8000, Node on 4000 (see
  [../README.md](../README.md)). They have no Dovetail, so the client polls the result of an async
  command, and the pages read the account again after each command.

The hash of the URL keeps the page, the user and the server: `#/checkout?user=ben&server=rails`.
The data of the server in the page is in memory: a reload starts with no accounts.

## How it is built

The app has no ember-cli and no Embroider. Vite builds it (`vite.config.ts`):

- `renderComponent` of `@ember/renderer` renders the `App` component into the page. The owner is
  a small object that gives the `ledger` service. There is no router: the hash is the state.
- The templates are `precompileTemplate` calls in strict mode. A Vite plugin compiles them at
  build time with `babel-plugin-ember-template-compilation` and the template compiler of
  `ember-source`.
- The `renamed-modules` map of `ember-source` gives the module names (`@ember/component`,
  `@glimmer/tracking`, ...).
- The server in the page needs some Node APIs. The shims in `src/shims` give them to the browser:
  SHA-1 and MD5 for the IDs and the stream hashes, `randomUUID`, `Buffer`, and an
  `AsyncLocalStorage` that keeps one store at a time. So the server in the page takes one request
  at a time (`src/backend.ts`).

The forms and the tables are plain HTML. The Lattice and Formwright versions come later.

## Tests

```sh
pnpm --filter rewards-demo-app test   # the shims: the hashes equal the hashes of node:crypto
pnpm --filter rewards-demo-app e2e    # builds, then runs the app in Chromium
```

The end-to-end test (`e2e/demo.e2e.ts`) uses the server in the page for the member and admin
flows: open, earn, the replay of a retry, a duplicate order, a hold and its capture, an
adjustment, a transfer, the clock and the expiry, points that expire in 12 hours, the inspector, and the pages that a member
cannot use. Then it runs one flow over HTTP on each server in `LEDGER_E2E_SERVERS` (the default is
`node`). The test starts the Node server on port 4000. Start the Rails and Django servers first:

```sh
LEDGER_E2E_SERVERS=node,rails,django pnpm --filter rewards-demo-app e2e
```

`CHROMIUM_PATH` sets the browser. Without it, Playwright uses its own Chromium
(`pnpm --filter rewards-demo-app exec playwright install chromium`).
