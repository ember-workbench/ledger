# Ledger: plan

Event sourcing on the server, in classes, for Ember apps.

Status: Draft. Date: 2026-12-12. Revision 15: a position for each member of a consumer group (see
"Changes in revision 15"). Revision 14: the site and the guide (see "Changes in revision
14"). Revision 13: the demo servers and the demo app (see "Changes in
revision 13"). Revision 12: the domain of the rewards demo (see "Changes in
revision 12"). Revision 11: the time of a command (see "Changes in revision 11"). Revision 10: the changes from the build of phase 10, the tooling. Revision 9: the changes from the build of phases 7 to 9, views,
processes, clocks and testing kits. Revision 8: the changes from the
build of phase 4, Python. Revision 7: the changes from the build of phase 3, Ember. Revision 6: the changes from the build of phase 5, Node. Revision 5: the changes from the build of phases 0 to 2. Revision 4: two command modes (201 and 202), and the rewards registry is
the example of the demo site only.

## Changes in revision 15

This change is a defect fix. Joe approved it on 2026-12-25. Decision 13 has it in short.

**The defect.** The members of a consumer group wrote their positions to one stream,
`<category>:position-<name>`. A member then started after the position of a different member, and did
not see its own messages before it. With two hosts, commands stayed `pending` and async views missed
events. All the servers of 0.1.0 have this defect. A host with no group does not have it.

- **Each member has its own stream**, `<category>:position-<name>+<member>of<size>`, for example
  `account:command+position-host+0of2`. A consumer with no group, or with a group of one, keeps
  `<category>:position-<name>`, and goes on from its position. Its data is the same, but a rewind and
  a rebuild add `groupSize: 1`, which 0.1 ignores. The `+` is the separator of an ID with parts, and
  the name works in the path of an inspect route.
- **A member that the group does not have is an error.** The members are from 0 to the size less one. A
  different number, or only one of the member and the size, gives a `ConfigurationError`. In 0.1, the
  host read nothing, or the messages of a member had no host, and nothing told the operator.
- **The shared stream has the start of the group**: a position with a `groupSize`. The position of a
  member has the `groupStart` that it follows, and a position with an old start is not valid. The
  rules are in [conformance/README.md](../conformance/README.md#the-positions-of-a-consumer).
- **A group of 0.1 goes on from the shared position**, and logs a warning. That position can be after
  messages that a member did not handle. A start from zero finds them, but it runs old commands with
  no decision of the operator, so the group does not do that. The guide tells how to find the
  commands with no result, and `rewind` handles them. See
  [Upgrade a group of Ledger 0.1](views-and-processes.md#upgrade-a-group-of-ledger-01).
- **The size is part of the name, and a new size starts at the lowest position of the old members.**
  A change of the size moves streams to different members, and the position of the new member can be
  after their messages. The lowest position is before each message that is not handled. The new
  members can get messages again, and each handler accepts that. The change from one host to a group,
  and back, has the same rule.
- **`rewind` and `rebuild` write one start in the shared stream.** Each member of a group of each size
  follows it, so the tools do not need the size of the group. A rebuild is still one write in the
  transaction of the view. `rewind` with a member and a size moves only that member. `streams` and
  `read` show the position of each member, because it is a stream.
- **Two hosts can have the same member at the same time**, as in a rolling deploy. They write to the
  same stream, and each position is correct: the host that wrote it handled each message before it.
  So no message is lost, and the two hosts can handle a message two times. A member that runs does
  not follow a group of a different size or a host of 0.1. So the shared stream can have the last
  position of an old host after the deploy, and the next restart starts the group there. The guide
  tells the operator to restart one new host when the last old host is stopped. Each start of a group
  writes one line to the log.
- **Not used:** a start from zero (old commands run again), the highest position of the old members
  (messages are lost), a list of all the position streams (a read of the full category), and an
  option with the size for `rewind` (a wrong size gives no error, and the members do not move).
- **The runtime suite has a third file of cases**, `conformance/runtime/groups.yaml`, with 16 cases.

## Changes in revision 14

These changes come from the build of the site and the guide in phase 12.

- **The colour of Ledger is `#8fd6a6`**, the green of ledger paper. The proposal `#e879f9` is
  the gem colour of Lattice. The light theme uses `#23704a` for text and `#1f6b44` for buttons.
  The gem is a page with three rules and an amber double rule under a total.
- **The site has no CSS framework**, as the skillsaw site (the reference of BRAND.md). It has the
  bar, the hero band, the grain, the section links and the footer kit of BRAND.md.
- **`scripts/build-site.mjs` writes the site.** The landing page comes from
  `site/_src/index.html`. The guide pages come from `docs/` and the README of each package, with
  `marked`; a link to a guide source becomes a link to its page, and a different repo path a link
  to GitHub. Prism highlights the code at build time, so the pages load no script for it. Its
  tests check that the pages in git are current and that each local link and anchor resolves.
- **The hero picture is a drawing of the inspector**, with the messages and the account of a real
  run of the Node demo server.
- **The live demo is the Node server in the page.** The Pages workflow builds the demo app into
  `site/demo/`. The landing page shows it in a frame, lower on the page.
- **Ledger is not in the family of the footer kit yet**, so the footer says "More from Ember
  Workbench". The Workbench repo needs Ledger in `footer/family.json` (kind `library`), its gem
  in `images/logos/ledger.svg`, a card on the page and an entry in `_tests/tools.mjs`. Then
  `workbench-footer.json` gets `"slug": "ledger"`.

## Changes in revision 13

These changes come from the build of the demo servers and the demo app in phase 11.

- **Each version of the demo has an HTTP server** with the same routes: Scribe, the Ledger routes,
  and `/rewards/...` for the views, the accounts and the clock of the demo. The user is the
  `X-Demo-User` header, so the demo has no sign-in. The host runs in the process of the server,
  because the views keep their rows in memory. The servers publish to no Dovetail: the client
  polls the result of an async command.
- **The demo has policies**: a member can send the commands of an account of their own, the admin
  can send each command, and the internal commands of the expiry and the transfer have no HTTP
  route. The Scribe catalog calls a policy with no context, so a policy allows a missing account.
- **The runtime of Rails and Django takes a clock** (`config.clock`, `LEDGER["CLOCK"]`), so the
  demo can move its time.
- **The demo app is a Vite app with no ember-cli.** `renderComponent` renders one component, the
  hash of the URL is the state, and a Babel plugin compiles the `precompileTemplate` calls at
  build time. The forms and the tables are plain HTML; Lattice and Formwright come in phase 15.
- **The app can run the Node demo server in the page.** So the demo site works with no server.
  Shims give the browser the Node APIs of the server (SHA-1, MD5, `Buffer`, `AsyncLocalStorage`).
  The server in the page takes one request at a time, because the shim of `AsyncLocalStorage`
  keeps one store. In-memory topics give the results and the entity changes at once.
- **A Scribe reply is a replay.** Scribe answers a client ID that it has with `200` and its first
  answer. The Ember client now gives `replayed: true` for a `200`, as for a Ledger replay.
- **The end-to-end tests use Playwright from Vitest**, on the built app. They run the member and
  admin flows with the server in the page, then one flow over HTTP on the Node, Rails and Django
  servers. The rewards CI job runs them on the three servers.
- **Not done in phase 11:** the Jig stories of the demo components. They move to phase 15, with
  Lattice and Formwright.

## Changes in revision 12

These changes come from the build of the rewards domain in phase 11.
[examples/rewards/domain.md](../examples/rewards/domain.md) is now the specification of the
domain. The section "The demo: a rewards points registry" below has the changes.

- **The account ID is `<member>+<program>`**, for example `m1+gold`. The cardinal ID is the member,
  so a consumer group spreads the members, and the program is the part after `+`.
- **The earn reservation is `earnReference-<reference>`.** A purchase reference is unique in the
  app, so the program is not part of the key. The first command with a reference owns it, also
  when the handler rejects that command.
- **More rejections.** Each command that can fail has a rejection event with a reason:
  `CaptureRejected`, `ReversalRejected`, `RefundRejected`, `TransferDeclined` and
  `TransferRefused`, as well as the earlier ones. `TransferFailed` is also the rejection of
  `points.transfer` (`invalid_points`, `same_account`).
- **A transfer has internal commands.** The process sends `points.send_transfer`,
  `points.receive_transfer` and `points.return_transfer` to the accounts, and
  `points.complete_transfer` or `points.fail_transfer` to the transfer. The events are
  `TransferStarted`, `TransferSent`, `TransferReceived`, `TransferReturned`, `TransferCompleted`
  and `TransferFailed`. A closed account that gets points back forfeits them.
- **The rule of the totals has each source of points**: earns, positive adjustments, refunds,
  transfers in and returns, against redemptions, expiry, forfeits, reversals (with the held points
  and the paid debt), negative adjustments, transfers out and the balance.
- **The views keep their rows in memory** in the demo, and the demo rebuilds them at start. The
  names have the prefix `rewards_`.
- **Each version has a property test**: 60 random commands on one account, with random steps of
  the clock. After each command it checks the rule of the totals, the lots and the holds, the
  snapshot against the full stream, and the views.
- **A CI job** runs the Ruby and Python versions. The Node version is in the pnpm workspace, so
  the Node job runs it.

## Changes in revision 11

This change comes from the start of phase 11. The rewards handlers decide with time: a lot
expires, a refund has a grace term. The store sets the time of a stored message from its own
clock, so a test cannot set it. So:

- **Each command has a `commandTime`** in its metadata: ISO 8601, UTC, with milliseconds. The
  runtime writes it from its clock when the sender did not give it. A clock gives the start of its
  interval.
- **The messages that follow a command copy it**: the events, the `ledger.handled` marker and the
  commands of a process. So a process decides with the time of the first command.
- **A handler reads it as `time`** (`h.time` in Node): `commandTime`, else the stored time, else
  now. The testing `handle` takes `time`.
- **The runtime suite has a `time` step**, and `send` takes `time`. The runner gets the clock of
  the runtime. Each case starts at 2026-01-01T00:00:00Z.

## Changes in revision 10

These changes come from the build of the tooling. The text below has them.

- **Each server package has the same commands**: host, streams, read, replay, rebuild, rewind,
  snapshot drop, contract and conformance. Rails has rake tasks, Django has management commands,
  FastAPI has `ledger-fastapi`, and Node has `npx ledger-ts`. See [cli.md](cli.md).
- **An inspector class in each language** gives the streams of a category, the messages of a
  stream, and the entity after each message (a replay with no cache and no snapshot). The CLI and
  the inspect routes use it. `conformance/runtime/inspector.yaml` checks it.
- **A snapshot drop does not delete a message.** It writes `ledger.snapshot_dropped` to the
  snapshot stream, so the message store stays append only. The store reads the full stream, then
  writes a new snapshot.
- **`conformance` asks for a confirmation**, because it writes test streams to the database of the
  app.
- **The inspect routes have their own policy**, `inspect_allowed`. The default allows no user.
- **`<LedgerInspector>` has its own entry point**, `@ledger-ts/ember/components/ledger-inspector`,
  because its template compiles in the build of the app. `InspectorModel` has its state and has
  the tests. The service gives `streamsOnPage`: the streams of the entities that the page watches.
- **The Event Modeling chart moves to phase 15**, with the Spline change. The contract does not
  say which events a command writes, so a chart from the contract would not be complete.
- **The intake skill is `skills/ledger-intake/SKILL.md`.**
- **A fix:** the Rails engine loaded `ledger.rake` two times, so each task ran two times.

## Changes in revision 9

These changes come from the build of the views, the processes, the clocks and the testing kits.
The text below has them.

- **A view is a class with a name, the categories that it reads, and a mode.** Inline views write
  in the transaction of the events. If an inline view raises, the command writes no events. A
  runtime with an inline view needs a store with transactions. Async views run in a consumer of
  the host, named after the view.
- **Each row of a view keeps the position of its last event.** A view ignores an event at or
  before that position. So a rewind or a restart of its consumer does not change a row two times.
- **A rebuild does not wait for the consumer.** The rebuild command clears the view, applies each
  event of its categories again, and moves the consumer of the view to the last global position.
  On a store with transactions, it does all of this in one transaction.
- **A process sends commands with deterministic IDs.** The ID of each command is a UUIDv5 of
  `process/<name>/<event id>/<key>`. The key is the index of the command by default. When a
  process gets an event again, it sends the same IDs, and the runtime replays the first results.
  The state of a process is an entity with its own stream, for example `transfer-<id>`, that its
  own commands change.
- **A process reads the events of other components through the correlation filter.** Its commands
  carry the correlation stream (by default, the stream of the event). The events that follow
  them carry it too. A consumer of the process reads only the events with that correlation
  category.
- **A clock is its own class, not a process.** The intervals start at the Unix epoch. The ID of
  each command is a UUIDv5 of `clock/<name>/<interval start>/<key>`. A late run or a second run
  in the same interval sends the same IDs.
- **The host runs the clocks and has `rewind(name)`.** The Rails host is a subclass of the core
  `Ledger::Host`.
- **`notify` on PostgreSQL moves to phase 14.** The hosts read at an interval (0.1 seconds by
  default).
- **The CloudEvents form has five extensions:** `ledgerposition`, `ledgerglobalposition`,
  `ledgerschemaversion` (when it is not 1), `ledgercausationid` and `ledgercorrelation`. See
  [views-and-processes.md](views-and-processes.md).
- **The testing kits have five parts:** `handle`, `project`, controls, a fixed clock and a
  harness. The harness uses the memory store and the memory publisher. See
  [testing.md](testing.md).
- **The property tests compare the runtime with a model of the rules**, in each language. 25
  sequences run by default.
- **The end-to-end set against the Rails demo and the Jig stories move to phase 11**, with the
  demo.
- **The runtime suite has a second file**, `conformance/runtime/processes.yaml`, with 11 cases:
  views, rebuilds, the transfer process and the clock. The fixture has a transfer component, two
  views, a process and a clock.
- **Node: the writer of a transaction has `db`**, the transaction of the adapter. An inline view
  writes its rows through it. FastAPI: an inline view writes through `store.bound_session`.

## Changes in revision 8

These changes come from the build of the Python packages. The text below has them.

- **There are three Python packages.** `ledger-py-core` (import `ledger_core`) is the core, with no
  dependencies. `ledger-django` and `ledger-fastapi` use it. The names `ledger` and `ledger-py`
  are taken on PyPI. PyPI also refuses `ledger-core`, because the project `ledgercore` exists. The
  folder of the core stays `python/ledger-core`.
- **The suites ship in `ledger-py-core`.** `ledger_core.conformance` has the store runner, the
  runtime runner, the account fixture and the points domain of the framework tests. A build hook
  copies the YAML into the wheel. A `conformance` command comes with the CLI in phase 10.
- **The Python classes use class attributes and decorators.** A field is `field.integer()`, a
  handler method has `@handle(Command)`, and a projection method has `@apply(Event)`. The policy
  of a command is the method `allowed(user, context)`. There is no `@ledger.command` decorator.
- **FastAPI has its own store: the SQL table through SQLAlchemy.** It is the same table. A Scribe
  command writes its events in the session of the Scribe run, so the events and the run commit
  together.
- **Topics go out after the commit.** Django uses `transaction.on_commit`. FastAPI publishes after
  the root transaction of the session commits; a savepoint does not publish. There is no Python
  Dovetail package: `DovetailPublisher` gives each document to a function of the app.
- **The hosts are `ledger_consume`.** `python manage.py ledger_consume` and
  `ledger-fastapi consume`, as `bin/rails ledger:consume`.
- **Django 5.2 or later.** On SQLite, the database needs `"transaction_mode": "IMMEDIATE"`. Django
  6.1 needs MySQL 8.4 or later. The tests run MySQL 8.0 with Django 5.2.
- **The routes of FastAPI are async, and the core is sync.** The routes run the core in the
  thread pool, as Scribe does.

## Changes in revision 7

These changes come from the build of `@ledger-ts/ember`. The text below has them.

- **The Ember types come from `ledger-ember-types`**, a generator in the package. Millwork
  codegen reads only OpenAPI, JSON:API and GraphQL, so a Ledger source is a change to Millwork.
  The Millwork normalizer stays in the list of changes to other tools.
- **The contract has `entityFrom`** for each command that takes its entity ID from the Scribe
  context. The generated argument type leaves that ID out.
- **The result of `run()` has `reason`**, and `accepted`, `rejected` and `waiting`. The rejection
  event is in `events`.
- **The Ember layer has no decorators and no template.** `entity()` keeps its state in
  `trackedObject` of `@ember/reactive`, so the package needs Ember 6.12 or later, and `tsc`
  builds it.
- **The topics use the Dovetail `Connection`** (`retain`, `onJoin`, `onFeed`), not the sync
  client. A Ledger topic needs no offline queue and no store. The client reads the state again
  after each join, so it does not lose a change from before the join or from a reconnect.
- **The fake server is `FakeLedger`**, not MSW. A test gives the answer of each command, and
  finishes async commands and changes presenters on the topics. It runs in the browser.
- **The tests of the Ember layer run in Node on the modules of ember-source**, with real
  tracking, destroyables and test waiters. The end-to-end tests use the Node server, Scribe and
  an in-page Dovetail server. A test of a rendered component waits for the demo app (phase 11).

## Changes in revision 6

These changes come from the build of `@ledger-ts/server`. The text below has them.

- **The Node classes are builder functions**, not decorators: `event()`, `command()`,
  `entity()`, `projection(Entity).apply()`, `handler().handle()`, `presenter()`. The types of the
  data come from the fields. Decorators need a compile step and give weaker types.
- **A Ledger command makes its Scribe command in Node too.** `scribeCommands({ runtime })` gives
  the `defineCommand()` entries. `ledgerFetch()` serves the Scribe routes and the Ledger routes in
  one fetch handler, so each framework with fetch handlers can mount it. There are no adapters
  per framework.
- **The answer to the client ID of another user is `409` with the code `bad-header`** and the
  source `X-Command-Client-Id`, in Ruby and Node. Scribe has a fixed list of error codes.
- **Integers in data and metadata are in the range of ±(2^53 − 1).** JavaScript cannot keep
  larger integers in JSON. Positions are strings, so this rule does not apply to them.
- **The MySQL category lock is a row in a lock table** (`<table>_locks`), not `GET_LOCK`. A
  `GET_LOCK` lock does not end with the transaction, and a pool cannot release it on the same
  connection.
- **SQLite in Node has no transaction capability.** Kysely keeps one SQLite connection, so a
  transaction blocks each other read. The late-commit case is skipped on SQLite.
- **The Node build is `tsc`.** tsup cannot write declarations with TypeScript 7. The package
  has a copy of the conformance suites, so `@ledger-ts/server/conformance` runs them.

## Changes in revision 5

These changes come from the specs and the Rails reference. The text below has them.

- **Check 2 uses the command position.** The sequence check of Eventide (the global position of
  the command) fails when two direct requests write their commands out of order. The entity now
  keeps the position of its last handled command in its command stream. A direct command first
  handles the earlier commands of its entity, in order.
- **The `ledger.handled` marker is in the entity stream**, with the events, in one write. Thus
  the marker and the events commit together, and the expected version covers both.
- **The client ID is Scribe's `X-Command-Client-Id`**, not an `Idempotency-Key` header.
- **Late commits: a category lock**, as Message DB does, not a high water mark. The store suite
  case fails on PostgreSQL and MySQL without the lock. See [sql-table.md](sql-table.md).
- **A Ledger command declares its Scribe entry** (`title`, `needs`, `entity_from`, `policy`). The
  engine makes the Scribe command class. Thus the core has no Rails dependency.
- **A cached entity is checked** against the last message of its stream. A rolled back
  transaction does not leave its events in the cache.
- **Two store operations:** `message_by_id` and `read_by_causation`, for results and replays.
- **MySQL is in the Ruby tests now**, through the Trilogy adapter.
- **Scribe 1.0 answers `201` for each run.** The `202` answers need Scribe change 1. See
  [scribe-changes.md](scribe-changes.md).

## Summary

Ledger is the event sourcing module of the Ember Workbench. The event sourcing runs on the
server. The Ember app is a client.

- **The server** has the classes: commands, events, entities, projections, handlers, stores and
  consumers. The concepts come from the Eventide Project. Each language has its own code and its
  own idioms: Ruby for Rails, Python for Django and FastAPI, and TypeScript for Node.
- **Commands are Scribe commands.** A Ledger command is a Scribe command class. It gets the
  Scribe command servers, the JSON Schema of its arguments, its policy and a place in the
  command palette.
- **Commands have two modes.** Direct mode handles the command in the request and returns
  `201 Created` with the result. Async mode returns `202 Accepted` with a Dovetail topic. The
  client waits on the topic for the result.
- **Idempotence is built in.** Four checks run on each command. A handler cannot skip them.
- **The Ember app** runs commands, reads entities through presenters, reads views through the API
  of the app, and gets changes from Dovetail topics. It has no event sourcing logic.
- **A contract** connects the server and the client. Each server exports a JSON file from its
  classes. Millwork codegen reads the file and writes TypeScript classes for the Ember app.
- **Stores** are adapters. A store adapter is supported when it passes the store conformance
  suite. The suite is YAML, with a runner for Ruby, Python and TypeScript.

The demo site uses one example: a rewards points registry with credits, debits and expiry. The
example runs on Rails, Django and Node. It is not part of the library.

Deliverables:

- The repo `joegaudet/ledger` (public, MIT).
- The `ledger-rails` gem, the `ledger-py-core`, `ledger-django` and `ledger-fastapi` Python
  packages, and the `@ledger-ts/server` and `@ledger-ts/ember` npm packages.
- The store conformance suite and the runtime conformance suite.
- A site and a guide at `ember-workbench.dev/ledger`, with the rewards demo on three servers.
- Changes in Scribe, Millwork, Dovetail, Benchdog, Lattice, Formwright, Real Enums, Harnessed,
  Jig, Spline and Skillsaw.

## Name and kind

- **Name:** Ledger. A ledger board is the board that a carpenter bolts to a wall to carry the
  joists of a deck. A ledger is also a record of debits and credits.
- **Kind:** `library` (BRAND.md section 7). `@ledger-ts/ember` goes in the Ember app. The server
  packages go beside it, as in Scribe and Benchdog.
- **Colour:** `#8fd6a6`, the green of ledger paper (revision 14). It is not in the table of
  BRAND.md section 3, and no gem of the family uses it.
- **Open items:** check the names on npm, RubyGems and PyPI. `django-ledger` is an accounting
  app on PyPI, so the Django package is `ledger-django`. The command-line tool `ledger` exists
  (plain-text accounting), so the CLI is `ledger-ts` in Node and a Rake or management command in
  Rails and Django.

## Sources

| Source                                      | What Ledger takes                                                                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Eventide Project                            | The concepts: messages, `follow`, entities, projections, stores with snapshots, handlers, consumers, controls, substitutes. No code |
| Eventide workshop (Message DB and Eventide) | Idempotence by sequence, expected version, reservation streams, the account component (the runtime suite fixture)                   |
| Message DB                                  | Stream names, categories, consumer groups and the store operations. A Message DB adapter comes after 1.0                            |
| Scribe                                      | Command classes, command servers, arguments as JSON Schema, policies, the palette                                                   |
| IETF Idempotency-Key draft, and Stripe      | The `Idempotency-Key` header, and the replay of the first response                                                                  |
| Marten                                      | View lifecycles (inline and async), view rebuilds, the high water mark for SQL stores                                               |
| Axon, and Greg Young on event versioning    | Upcasters, explicit type names, weak schema                                                                                         |
| Event Modeling                              | The chart of commands, events and views, and given/when/then scenarios                                                              |
| CloudEvents                                 | The export form for events that leave the system                                                                                    |

## Terms

Use one word for one meaning. The API, the guide and the site use these words only. The words
are the same in each language. The code that uses them is idiomatic to each language.

| Term          | Meaning                                                                                                 | Do not use              |
| ------------- | ------------------------------------------------------------------------------------------------------- | ----------------------- |
| Message       | A command or an event.                                                                                  |                         |
| Command       | A request for a change. It is a Scribe command. A handler can reject it. The name is a verb.            | action, intent          |
| Event         | A change that occurred. The name is in the past tense: `PointsRedeemed`.                                | fact, delta             |
| Stream        | The ordered messages of one entity: `pointsAccount-gold+42`.                                            | log                     |
| Category      | The first part of a stream name: `pointsAccount`.                                                       | collection              |
| Entity        | The state of one stream. A projection builds it. The store saves it as a snapshot. The DDD "aggregate". | aggregate, model        |
| Projection    | A class with one `apply` for each event type. It applies events to an entity.                           | reducer, evolver        |
| Snapshot      | An entity, serialized, with the version of the stream at that point.                                    | cache, checkpoint       |
| Store         | Reads entities. It uses its cache and the last snapshot, then applies the events after them.            | repository              |
| Message store | The database of streams.                                                                                | event store             |
| Store adapter | A class that connects Ledger to one database. It implements the message store interface.                | driver, backend         |
| Handler       | A class with one `handle` for each command type. It reads an entity and writes events.                  | command bus             |
| Result        | The outcome of one command: its status (`accepted`, `rejected`) and the events that it caused.          | response, outcome       |
| Consumer      | Reads one category in order, keeps its position and sends each message to its handlers.                 | subscriber, listener    |
| View          | A table that a handler of a consumer writes from many streams.                                          | read model, query model |
| Presenter     | A server function that gives the client fields of an entity.                                            | serializer, DTO         |
| Process       | A handler that reacts to events and sends commands to other streams.                                    | saga, process manager   |
| Topic         | A Dovetail channel. The client waits on it for a result, or for the changes of an entity.               | Dovetail stream         |
| Position      | The place of a message in its stream (`position`) or in the message store (`global_position`).          | offset                  |
| Version       | The position of the last message in a stream. A write gives the version that it expects.                | revision                |
| Sequence      | The global position of the command that caused an event.                                                |                         |

Question 7 of the intake said "Dovetail streams". The plan says "Dovetail topic", so "stream" has
one meaning: a stream of messages in the message store.

## Proposed design

### The parts

```text
              Ember app (a client)
  @scribe-ts/commands-client: run a command      @ledger-ts/ember: entity(), results
  classes generated from ledger-contract.json
       |  POST a command                        ^  Dovetail topics: results, entity changes
       |  GET /ledger/presenters/...            |
       v                                        |
  Server: Rails, Django or Node
  Scribe command server -> Ledger runtime -> command stream
       |  201 Created (direct)                    |
       |  202 Accepted + topic (async)            v
                                handler -> store -> entity (cache, snapshot, events)
                                  |
                          events -> event stream -> consumers -> views, processes
                                  |
                          store adapter -> SQL table (Postgres, MySQL, SQLite) or memory
```

### Command modes and HTTP codes

Each command class declares its mode: `direct` or `async`. The default is `direct`.

- **Direct mode.** The request writes the command, handles it and returns `201 Created`. The body
  is the result. The `Location` header is the URL of the command.
- **Async mode.** The request writes the command and returns `202 Accepted`. The body has the
  command ID and a Dovetail topic. A consumer handles the command. The runtime then publishes the
  result on the topic.

| Case                                        | Direct mode                                           | Async mode                                  |
| ------------------------------------------- | ----------------------------------------------------- | ------------------------------------------- |
| The command is written                      | `201 Created`, the result, `Location`                 | `202 Accepted`, `{ id, topic }`, `Location` |
| The same `X-Command-Client-Id` again        | The first response again, `Idempotent-Replayed: true` | The same                                    |
| The arguments do not match their schema     | `422 Unprocessable Content`, no write                 | The same                                    |
| The policy refuses the user                 | `403 Forbidden`, no write                             | The same                                    |
| The handling does not finish in the request | `202 Accepted`, `{ id, topic }`                       |                                             |

- A rejection is a result, not an error. A command that a handler rejects gets `201 Created`
  with the status `rejected` and the rejection event.
- `GET` on the `Location` gives the status of the command: `pending`, `accepted` or `rejected`,
  with the events.
- The topic of a command is `ledger.command.<id>`. After it subscribes, the client reads the
  `Location` one time. So it does not lose a result that came before the subscription.
- The host runs a consumer on the command streams of each category. In async mode, it handles
  the commands. In direct mode, it finishes a command that a request wrote but did not finish,
  for example after a crash or after 3 version conflicts. Idempotence check 2 stops a second run.
- After it handles a command, the runtime writes a `ledger.handled` message to the entity stream,
  in the same write as the events. It has the command ID, the status and the reason. The
  `Location`, the replay of a duplicate and the topic all read it.

### Idempotence

Idempotence is a rule of Ledger. The runtime does these four checks. A handler cannot turn them
off.

1. **Message ID.** The client sends an `X-Command-Client-Id` header with each command. It becomes
   the message ID. The store refuses a second message with that ID. The server then returns the
   first result.
2. **Command position.** The entity keeps the position of its last handled command in its
   command stream. A command at or before that position does not run again. This covers a
   consumer that gets a message two times, and a direct command that the consumer sees after the
   request handled it. A direct command first handles the earlier commands of its entity, in the
   order of the command stream.
3. **Reservation streams.** A command can declare a business key, for example the reference of a
   purchase. The runtime writes `<name>-<key>` with expected version `-1`. A second command with
   the same key fails that write and gets a rejection.
4. **Expected version.** Each event write gives the version that it expects. Two writers cannot
   append at the same position. On a conflict, the runtime reads again and runs the handler
   again, up to 3 times.

The runtime suite sends each command three times through each path: the same request again, a
consumer that gets it again, and a new request with the same business key.

### The steps of a command

1. The Ember app runs a Scribe command, from code or from the palette. The client adds the
   `X-Command-Client-Id`.
2. The Scribe command server checks the arguments with their JSON Schema and runs the policy.
3. Ledger writes the command to its command stream. For a known message ID, it returns the first
   response (check 1).
4. In async mode, the request returns `202 Accepted`, and the consumer does steps 5 to 10.
5. The runtime writes the reservation stream, if the command declares a business key (check 3).
6. The store reads the entity. It uses the cache, then the last snapshot, then the events after
   the snapshot.
7. The runtime skips the command if the entity has its command position (check 2). If not, it
   handles the earlier commands of the entity, then this one. It runs the
   handler.
8. The runtime writes the events with the expected version (check 4), and the `handled` message.
   With the `transaction` capability, the reservation, the events and the `handled` message
   commit in one transaction.
9. The store writes a snapshot after each 100 events.
10. The server publishes the result on the command topic, and the change on the entity topic.
11. In direct mode, the request returns `201 Created` with the result.

### Server classes

Ledger has its own code in each language. It does not use the Eventide gems. These examples come
from the demo.

```ruby
class RedeemPoints < Ledger::Command # the engine makes its Scribe command class
  type "points.redeem" # the message type is also the Scribe ID
  title "Redeem points"
  mode :direct # or :async
  id_field :account_id
  entity_from :points_account # the ID comes from the Scribe context, and is a need
  policy PointsAccountPolicy, :redeem?
  attribute :account_id, :string, required: true
  attribute :points, :integer, required: true # the arguments schema comes from the attributes
end

class PointsRedeemed < Ledger::Event
  type "points.redeemed"
  attribute :account_id, :string
  attribute :points, :integer
  attribute :allocations, Allocation, array: true
  attribute :time, :time
end

class PointsAccount < Ledger::Entity
  schema_version 1
  snapshot every: 100

  attribute :status, AccountStatus, default: AccountStatus::OPEN
  attribute :lots, Lot, array: true, default: []

  def available(at) = lots.select { _1.usable?(at) }.sum(&:remaining)

  # The lot that expires first pays first. Nil when the points are not sufficient.
  def allocate(points, at) = Allocation.earliest_expiry_first(lots, points, at)
end

class PointsAccountProjection < Ledger::Projection
  entity PointsAccount

  apply PointsRedeemed do |redeemed|
    redeemed.allocations.each { entity.take(_1.lot_id, _1.points) }
  end
end

class PointsAccountHandler < Ledger::Handler
  category :points_account
  projection PointsAccountProjection

  handle RedeemPoints do |command, account|
    next reject(RedemptionRejected, command, reason: :account_not_open) unless account.open?

    allocations = account.allocate(command.points, command.time)
    next reject(RedemptionRejected, command, reason: :insufficient_points) if allocations.nil?

    write PointsRedeemed.follow(command, allocations:)
  end
end

Ledger.present PointsAccount, as: :wallet do |account, at|
  { available: account.available(at), expiring: account.expiring(at, within: 30.days) }
end
```

`follow` copies the fields that have the same name and sets the causation metadata. `write` and
`reject` add events to the result. The runtime writes them after the block (step 8).

The same classes in Django and Node use the idioms of each language:

```python
# Django and FastAPI. Sync handlers first.
class RedeemPoints(Command):
    type = "points.redeem"
    title = "Redeem points"
    id_field = "account_id"
    entity_from = "points_account"
    account_id = field.string(required=True)
    points = field.integer(required=True)

    @staticmethod
    def allowed(user: User, context: dict[str, str]) -> bool:
        return rewards.can_redeem(user, context["points_account"])


class PointsAccountHandler(Handler):
    category = "pointsAccount"
    projection = PointsAccountProjection

    @handle(RedeemPoints)
    def redeem(self, command: RedeemPoints, account: PointsAccount) -> None:
        allocations = account.allocate(command.points, command.time)
        if allocations is None:
            self.reject(RedemptionRejected, command, reason="insufficient_points")
            return
        self.write(PointsRedeemed.follow(command, allocations=allocations))
```

```ts
// Node. Builder functions. scribeCommands() makes the Scribe command of each Ledger command.
export const RedeemPoints = command(
  "points.redeem",
  {
    accountId: field.string({ required: true }),
    points: field.integer({ required: true }),
  },
  {
    title: "Redeem points",
    mode: "direct",
    idField: "accountId",
    entityFrom: "points_account",
    allowed: canRedeem,
  },
);

export const pointsAccountProjection = projection(PointsAccount).apply(
  PointsRedeemed,
  (account, redeemed) => {
    for (const allocation of redeemed.data.allocations)
      take(account, allocation.lotId, allocation.points);
  },
);
```

### The Ember app

The Ember app is a client. The server does the work. `@ledger-ts/ember` adds three things to the
Scribe commands client: the `entity()` resource, the wait on a command topic, and the typed
result.

```ts
import Component from '@glimmer/component';
import { service } from '@ember/service';
import { entity, type LedgerService } from '@ledger-ts/ember';
import { RedeemPoints, Wallet } from 'my-app/ledger/rewards'; // generated from the contract

export default class WalletCard extends Component<{ Args: { accountId: string } }> {
  @service declare ledger: LedgerService;

  wallet = entity(this, Wallet, () => this.args.accountId);

  redeem = async (points: number) => {
    // 201: the result is in the response. 202: run() waits on the Dovetail topic.
    const result = await this.ledger.run(RedeemPoints, { points }, { points_account: this.args.accountId });
    if (result.rejected) this.error = result.reason; // typed: 'insufficient_points' | ...
  };

  <template>
    <p>{{this.wallet.value.available}} points</p>
  </template>
}
```

- `run()` gives the same result for both modes. For `202`, it waits on the command topic. After a
  time limit, the result has the status `pending`, and the app can read the `Location` later.
- `entity()` reads the presenter. It subscribes to the entity topic and shows each change.
- The Ledger commands are also in the Scribe palette. The palette waits on the topic of an async
  command.
- There is no offline queue and no client copy of a handler.

### Stream names

The names follow Message DB, so a Message DB adapter after 1.0 can use the same streams.

| Stream                       | Has                                                       |
| ---------------------------- | --------------------------------------------------------- |
| `<category>-<id>`            | The events of one entity                                  |
| `<category>:command-<id>`    | The commands for one entity, and their `handled` messages |
| `<category>:snapshot-<id>`   | The snapshots of one entity                               |
| `<category>:position-<name>` | The position of a consumer, or the start of a consumer group |
| `<category>:position-<name>+<member>of<size>` | The position of one member of a consumer group |
| `<reservation>-<key>`        | A reservation stream for a business key                   |

### The contract

Each server exports `ledger-contract.json`: `rails ledger:contract`,
`python manage.py ledger_contract` or `npx ledger-ts contract`. The file has:

- each command: its Scribe ID, arguments schema, needs, stream and mode,
- each event: its type, fields, JSON Schema and schema version,
- each presenter and its fields,
- the rejection events of each command, and their reason codes,
- the names of the topics,
- the version of the contract format.

`ledger-ember-types` writes a ref for each command and presenter, with the types of the
arguments, the context, the reason codes and the presenter data. Later, a Millwork normalizer
can write the same refs with Real Enums for the reason codes.

### Topics

| Topic                         | Has                                       |
| ----------------------------- | ----------------------------------------- |
| `ledger.command.<id>`         | The result of one command                 |
| `ledger.entity.<stream name>` | The version of an entity after each write |

Views use the Dovetail live store updates in WarpDrive. Open item: the payload and the
authorization of a topic follow the Dovetail API. A command topic has the command ID in its name,
and the client makes that ID.

### Store adapters

A store adapter implements the message store interface. The operations have the shape of the
Eventide message store, with the names of each language:

| Operation     | Does                                                                                   |
| ------------- | -------------------------------------------------------------------------------------- |
| write         | Appends messages to a stream with an expected version. Refuses a duplicate message ID. |
| read stream   | Reads a stream from a position, in batches.                                            |
| read category | Reads a category from a global position, with a correlation and a consumer group.      |
| last message  | Reads the last message of a stream (snapshots, positions, `handled`).                  |

Snapshots and consumer positions go in the message store, in their own streams. A separate
snapshot store, for example Redis, is an adapter with its own tests.

An adapter declares its capabilities: `notify` (it can wake a consumer), `transaction` (the
reservation, the events, the `handled` message and an inline view commit together) and
`consumer_groups`. Without `notify`, a consumer polls.

The adapters in 1.0:

| Adapter   | Ruby         | Python                  | Node   | Databases               |
| --------- | ------------ | ----------------------- | ------ | ----------------------- |
| Memory    | yes          | yes                     | yes    |                         |
| SQL table | ActiveRecord | Django ORM, SQLAlchemy  | Kysely | Postgres, MySQL, SQLite |

The SQL table adapter is the reference store. It has one table:

```text
ledger_messages
  global_position  bigint, primary key, identity
  id               uuid, unique                       (check 1)
  stream_name      text, category text, stream_id text
  position         bigint, unique with stream_name    (expected version, check 4)
  type             text
  data, metadata   json
  time             timestamp with microseconds
  group_hash       bigint                             (consumer groups)
```

The adapter calculates `group_hash` at write time with one fixed hash function. So Ruby, Python
and Node put a stream in the same consumer group. The suite has fixed test vectors.

After 1.0: Message DB, KurrentDB and DynamoDB.

### The store conformance suite

The suite is YAML in `conformance/store/`. Each language has a runner:

```text
rails ledger:conformance STORE=MyApp::DynamoStore
python manage.py ledger_conformance --store=myapp.stores.DynamoStore
npx ledger-ts conformance ./src/dynamo-store.ts
```

The suite tests:

- write and read of one message, and of a batch,
- expected version: a match, a mismatch, and `-1` for a stream that must not exist,
- one write wins when 20 writers give the same expected version at the same time,
- a duplicate message ID is refused,
- category reads in global position order, with batch sizes,
- a consumer does not skip a message that commits late (the category lock test),
- consumer groups: the fixed hash vectors, and each stream goes to one member,
- correlation filters,
- positions above 2^53, Unicode data, metadata and time with microseconds,
- snapshots and positions in their streams.

The runner skips the tests of a capability that the adapter does not declare. CI runs the suite
on each adapter and database of the repo. A store adapter that passes is supported.

### The runtime conformance suite

The runtime suite checks the server packages, not the stores. It is YAML in
`conformance/runtime/`. Its fixture is the account component of the Eventide workshop: open,
deposit, withdraw and close. Each server package has the fixture in its tests.

The suite tests:

- the HTTP codes of the two modes, the `Location` and the replay of a duplicate,
- the four idempotence checks, through each path,
- the result on the command topic, and a result that comes before the subscription,
- a direct command that the request did not finish, and that the consumer finishes,
- the retry on a version conflict,
- the entity from a snapshot and the entity from the full stream are equal,
- a snapshot with an old `schema_version` is not used,
- upcasters and the weak schema reader,
- consumer positions after a restart,
- the position of each member of a consumer group, a change of its size, and its rewind and rebuild
  (`groups.yaml`),
- inline and async views, the rebuild, a process and a clock (`processes.yaml`),
- the contract export.

A property test runs random command sequences on the fixture in each language. After each
sequence, the entity from a snapshot equals the entity from the full stream, and a second run of
each command writes nothing.

### Consumers, views and processes

- A consumer reads one category from its last position. It writes its position each 100
  messages. It can be one member of a consumer group. Each member has its own position (decision 13).
- Each server has a host that runs its consumers: `bin/rails ledger:consume`,
  `python manage.py ledger_consume`, `ledger-fastapi consume` and the `Host` class of
  `@ledger-ts/server` (`npx ledger-ts host` comes with the CLI in phase 10). The Python hosts are
  sync.
- A view is a table of the app: ActiveRecord, Django ORM, SQLAlchemy or Kysely. A view writes
  inline (in the transaction of the events) or async (in a consumer). Each row keeps the position
  of its last event.
- To rebuild a view, the rebuild command clears the table, applies each event again and moves
  the consumer of the view to the end.
- A process is a handler of events that sends commands. Its state is an entity with its own
  stream. Its commands have deterministic IDs.
- A clock sends commands one time in each interval. Its commands have deterministic IDs.

See [views-and-processes.md](views-and-processes.md).

### Snapshots

- The store writes a snapshot after 100 events. Each entity class can change the interval.
- A snapshot has the entity, the stream version and the `schema_version` of the entity class.
- The store does not use a snapshot with a different `schema_version`. It applies the stream from
  the start.

### Schema change

- Events in the message store do not change. A correction is a new event.
- Each event type has a `schema_version` in its metadata. An upcaster changes data of one schema
  version to the next when the store reads it.
- A reader ignores fields that it does not know.
- A CloudEvents export gives the form of an event for other systems.

### Positions on the wire

Positions and versions are strings in JSON. JSON numbers lose precision above 2^53.

### Tests of the Ember app

- Unit and component tests use `FakeLedger` of `@ledger-ts/ember/test-support`. A test gives
  the answer of each command, finishes async commands on the topic, and changes presenters.
- A small end-to-end set runs the demo app in Chromium, with the server in the page and on the
  Node, Rails and Django demo servers, in CI.
- Jig stories show components with recorded presenter values and results (phase 15).

## The demo: a rewards points registry

The demo site uses a rewards points registry as its example. It shows Ledger on a real domain:
credits, debits, holds, reversals, refunds, transfers and expiry. The demo is in `examples/` and
on the site. It is not part of the packages.

### The rules

These are the answers to questions 14 to 31.

- One stream for each member in each program: `pointsAccount-<member>+<program>`. Points are
  whole numbers.
- Each earn makes a lot: points, points remaining, the time earned, the time available, the
  expiry time, the source and the reference.
- The app calculates the points and the expiry time from its program rules. The event keeps the
  expiry time, so a later rule change does not move old lots.
- Each lot has a fixed expiry time. Rolling expiry is an option: activity writes `ExpiryExtended`
  for each lot.
- A lot can have an `available_time` in the future (pending points).
- A debit takes the lot that expires first. For equal expiry times, the lot earned first pays
  first.
- A lot that has passed its expiry time is not spendable, even before `PointsExpired` is written.
  The handler uses the time of the command.
- Holds: reserve, capture and release. A hold keeps its points even when their lot expires. After
  a release, those points expire at the next run of the expiry clock.
- A reversal of a purchase takes the remaining points of its lot. If the member spent them, the
  rest becomes a debt. The next earns pay the debt first.
- A refund of a redemption gives the points back to their lots. An expired lot comes back as a
  new lot with the grace term of the program.
- Admins can adjust points with a reason code. An adjustment cannot make the balance less than
  zero.
- States: open, suspended (earns only) and closed (points forfeited, later commands rejected).
- A transfer is a process across two accounts, in async mode. Each credited lot keeps the expiry
  time of the lot that paid it.
- One purchase reference earns one time, through the reservation stream
  `earnReference-<reference>` (idempotence check 3).

### Messages

| Commands                   | Mode   | Events                                                        |
| -------------------------- | ------ | ------------------------------------------------------------- |
| `points.open_account`      | direct | `AccountOpened`                                               |
| `points.earn`              | async  | `PointsEarned`, `EarnRejected`                                |
| `points.redeem`            | direct | `PointsRedeemed`, `RedemptionRejected`                        |
| `points.reserve`           | direct | `PointsReserved`, `ReservationRejected`                       |
| `points.capture`           | direct | `PointsRedeemed` (with the hold ID), `CaptureRejected`        |
| `points.release`           | direct | `ReservationReleased`                                         |
| `points.reverse_earn`      | async  | `EarnReversed`, `ReversalRejected`                            |
| `points.refund`            | async  | `RedemptionRefunded`, `RefundRejected`                        |
| `points.adjust`            | direct | `PointsAdjusted`, `AdjustmentRejected`                        |
| `points.expire`            | async  | `PointsExpired` (one for each lot), `HoldEnded`               |
| `points.extend_expiry`     | async  | `ExpiryExtended`                                              |
| `points.suspend_account`   | direct | `AccountSuspended`                                            |
| `points.reinstate_account` | direct | `AccountReinstated`                                           |
| `points.close_account`     | direct | `AccountClosed`, `PointsForfeited`                            |
| `points.transfer`          | async  | `TransferStarted`, `TransferFailed`                           |
| `points.send_transfer`     | direct | `TransferSent`, `TransferDeclined` (sent by the process)      |
| `points.receive_transfer`  | direct | `TransferReceived`, `TransferRefused` (sent by the process)   |
| `points.return_transfer`   | direct | `TransferReturned`, `PointsForfeited` (sent by the process)   |
| `points.complete_transfer` | direct | `TransferCompleted` (sent by the process)                     |
| `points.fail_transfer`     | direct | `TransferFailed` (sent by the process)                        |

The demo has both modes. A member waits for a redemption, so it is direct. A purchase earns
points after checkout, so the earn is async, and the wallet shows the new points when the result
comes on the topic.

### Views

| View                    | Rows                                                                   | Used by                           |
| ----------------------- | ---------------------------------------------------------------------- | --------------------------------- |
| `rewards_balances`      | One for each account: status, balance, reserved, debt                  | Admin search, a Lattice grid      |
| `rewards_statement`     | One for each event: time, kind, points, reference, balance after       | The member statement              |
| `rewards_expiring_lots` | One for each lot with points left, and one for each hold               | The expiry clock, reminder emails |
| `rewards_liability`     | One for each program and month: earned, redeemed, expired, outstanding | Finance                           |

### The expiry clock

The expiry clock, `rewards_expiry`, runs each 5 minutes. It reads `rewards_expiring_lots` and
the holds that end. It sends `points.expire` with the current time to each account that has an
expired lot or an ended hold. The handler decides. So a late run or a double run of the clock
changes nothing.

### The demo scenarios

The scenarios are YAML in `examples/rewards/scenarios/`. The Rails, Django and Node demos run the
same files.

1. An earn makes a lot with its expiry time.
2. A second earn with the same reference is rejected as a duplicate.
3. A redemption takes points from the lot that expires first.
4. A redemption above the available points is rejected.
5. A redemption does not use a lot that expired before the command time, with no `PointsExpired`
   event yet.
6. A redemption does not use points before their `available_time`.
7. `points.expire` writes `PointsExpired` for each lot that has expired and has points left.
8. A second `points.expire` at the same time writes nothing.
9. A hold reduces the available points. The balance stays the same.
10. A capture writes `PointsRedeemed` with the held lots.
11. A release, or the end of a hold, gives back the held points.
12. A lot that expires during a hold stays held. After the release, it expires at the next clock
    run.
13. A reversal of a spent earn makes a debt. The next earn pays the debt first.
14. A refund gives the points back to their lots. An expired lot comes back with the grace term.
15. A suspended account accepts earns. It rejects redemptions and holds.
16. A closed account forfeits its points. It rejects later commands.
17. A transfer debits one account and credits the other. If the credit fails, the process gives
    the points back to the first account.

The demo also has a property test. After each command, the rule of the totals in
[domain.md](../examples/rewards/domain.md) holds: the points in (earns, positive adjustments,
refunds, transfers in, returns) equal the points out (redemptions, expiry, forfeits, reversals,
negative adjustments, transfers out) and the balance. The balance is not less than zero.

### The demo pages

The app is in `examples/rewards/app` ([its README](../examples/rewards/app/README.md)).

- A wallet: the balance, the lots in the order of use, a redeem form, and the statement view.
- A checkout: a card payment earns points (async), and a payment with points holds them, then
  captures or releases the hold.
- An admin page: the accounts, adjust, reverse, refund, extend, suspend, reinstate and close, a
  transfer, the clock of the demo, and the liability view.
- The last command of each page, with two buttons: send it again with the same client ID (a
  replay), or with a new one (the domain decides, for example `duplicate_reference`).
- A list of the command requests and their HTTP codes, and `<LedgerInspector>` for the admin.
- A switch between the server in the page and the Rails, Django and Node servers on localhost.
- Plain tables and forms now. Lattice for the statement and Formwright for the admin forms come in
  phase 15.

## Interview record

Each question of the intake, with its answer. "Recommended" means that the answer was the
proposal of the plan. Questions 1 to 40 were asked on 2026-12-12. The request of 2026-12-11 gave
the first facts: Eventide, server-side classes, Rails and Django, the rewards registry, and
stores of any kind with tests.

### Scope and connection

1. **Which servers are in 1.0?** Rails, Django and Node. FastAPI uses the Python core. Laravel
   comes after 1.0. (Recommended.)
2. **Which server comes first?** Rails, as the reference. (Recommended.)
3. **Does the Rails package use the Eventide gems?** No. Ledger has its own Ruby core with the
   Eventide concepts. (Changed from the proposal.)
4. **How do the Django and Node packages work?** Idiomatic to each language. The concepts and
   message names are the same. (Changed from the proposal.)
5. **How does the Ember app get the types?** From `ledger-contract.json`, through Millwork
   codegen. (Recommended.)
6. **What can the Ember app read?** Presenters and views. (Recommended.)
7. **How do live updates work?** Through Dovetail. (Your answer: "Dovetail streams". The plan
   calls them topics.)
8. **Can commands wait offline?** The Ember app is a client. The servers do the work. Ledger has no
   offline logic in the client. (Your answer.)

### Commands

9. **Direct mode or async mode?** Both. Direct is the default. Direct returns `201 Created`.
   Async returns `202 Accepted` with a Dovetail topic to wait on. (Recommended, then your note
   on the HTTP codes and the topic.)
10. **How do we stop a double write?** The message ID and the sequence check. Idempotence is
    enforced, and the site says so in a section of its own. (Your answer: the first option, with
    strict enforcement.)
11. **What happens on a version conflict?** The handler runs again, up to 3 times. (Recommended.)
12. **Who can send a command?** A policy for each command. (Recommended.)
13. **Where is validation?** The schema at the endpoint and the rules in the handler. Ledger
    commands are Scribe commands. (Your answer: the first option, with the existing commands.)

### The demo: rewards registry

These answers apply to the demo only.

14. **What is one stream?** One account for each member in each program. (Recommended.)
15. **What is the unit?** Whole points. (Recommended.)
16. **How are credits tracked?** Lots, each with its expiry time. (Recommended.)
17. **Where does the expiry time come from?** The app calculates it. The event keeps it.
    (Recommended.)
18. **Which expiry policies?** Fixed for each lot, and rolling as an option. (Recommended.)
19. **Which lot pays a debit?** The lot that expires first. (Recommended.)
20. **Are there pending points?** Yes, by `available_time`. (Recommended.)
21. **What makes points expire?** The expiry clock process. (Recommended.)
22. **Can a member spend a lot after its expiry time, before the event?** No. The command time
    decides. (Recommended.)
23. **Are there holds for checkout?** Yes: reserve, capture and release. (Recommended.)
24. **What if a lot expires during a hold?** The hold protects it. (Recommended.)
25. **What does a reversal of spent points do?** It makes a debt that the next earns pay.
    (Recommended.)
26. **What does a refund of a redemption do?** The points go back to their lots, with a grace
    term for an expired lot. (Recommended.)
27. **Are there manual adjustments?** Yes, never below zero. (Recommended.)
28. **What are the account states?** Open, suspended and closed. (Recommended.)
29. **Can members transfer points?** Yes, as a process. (Recommended.)
30. **How does one purchase earn one time?** A reservation stream. (Recommended.)
31. **Which views?** `balances`, `statement`, `expiring_lots` and `liability`. (All four.)

### Stores and tests

32. **What interface does a Ruby store adapter implement?** Ledger's own interface, with the
    shape of the Eventide message store. (Recommended.)
33. **What is the name?** Ledger. It must be a woodworking name. (Your note, then the
    recommended option.)
34. **Which adapters are in 1.0?** Memory and the SQL table adapter. Message DB comes after 1.0.
    (Your answer.)
35. **Where do snapshots and positions go?** In the message store, in their own streams.
    (Recommended.)
36. **How do we test the domain?** Shared YAML and native tests. (Recommended.) The library has
    the runtime suite. The demo has its own scenarios.
37. **Are there property tests?** Yes, on each server. (Recommended.)
38. **How do we test the Ember app?** A fake server for unit and component tests, and a small
    end-to-end set against the Rails demo server. (Your answer: both.)
39. **When is 1.0?** When Rails, Django and Node pass the store suite and the runtime suite, and
    the demo runs on each. (Recommended.)
40. **Django: sync or async?** Sync first. The FastAPI router is async. (Recommended.)

### Notes after the intake

- The rewards registry is the example of the demo site. It is not the product. (2026-12-12)
- Two command modes: `201 Created` and `202 Accepted` with a Dovetail topic to wait on.
  (2026-12-12)

## Work items

### Phase 0: Scaffold

The repo with `packages/` (npm), `ruby/`, `python/`, `conformance/` and `examples/`. CI for three
languages and three databases. The Ember Workbench release kit for npm, and release jobs for
RubyGems and PyPI.

### Phase 1: Specs

The store suite and the runtime suite in YAML, with the account fixture. The contract format. The
HTTP codes of the two modes and the topic names. The changes that Ledger needs in Scribe (see
Phase 15). Each later phase lands on these files.

### Phase 2: Rails, the reference

`ledger-rails`: commands on Scribe, the two modes, events, entities, projections, handlers, the
store with the cache and snapshots, the four idempotence checks, the `handled` message,
presenters and the contract export. The memory adapter and the ActiveRecord adapter on Postgres.
Both suites are green.

### Phase 3: Ember

`@ledger-ts/ember`: the service, `run()` for `201` and `202`, `entity()`, test waiters and the
generated types. The Dovetail topics. The fake Ledger server. Publish 0.x after this phase: the
first full path from the Ember app to the store and back. (Done, except the publish. The path is
tested from the client through Scribe, the Node runtime and an in-page Dovetail server.)

### Phase 4: Django and FastAPI

`ledger-django` (sync) and `ledger-fastapi` (async), on Scribe's Python command servers. The
Django ORM adapter. Both suites are green. (Done: `ledger-py-core` with the memory store,
`ledger-django` with the Django ORM store, and `ledger-fastapi` with the SQLAlchemy store. Both
suites are green on SQLite, PostgreSQL and MySQL.)

### Phase 5: Node

`@ledger-ts/server` on Scribe's `defineCommand()`, with one fetch handler for each framework that
takes fetch handlers. The Kysely adapter. Both suites are green. (Done: memory, SQLite,
PostgreSQL and MySQL.)

### Phase 6: SQL table adapters on three databases

ActiveRecord, Django ORM and Kysely on Postgres, MySQL and SQLite. Start with a spike on late
commits (see Risks). The category lock test passes on each database. (Done: Active Record in
phase 2, Kysely in phase 5, the Django ORM and SQLAlchemy in phase 4. The late commit test fails
on PostgreSQL and MySQL when the lock is removed, for each adapter.)

### Phase 7: Consumers, views and processes

The hosts, the command consumers, positions, consumer groups and `notify` on Postgres. Inline and
async views, and the rebuild command. Processes, and processes on a clock. (Done, without
`notify`, which moves to phase 14. The runtime suite has `processes.yaml`.)

### Phase 8: Schema change

`schema_version`, upcasters and the weak schema reader in each language. The CloudEvents export. (Done:
`schema_version`, the upcasters and the weak schema reader came in phases 2 to 5.)

### Phase 9: Testing kits

Given/when/then helpers, controls and substitutes in each language. The property tests. The
end-to-end set against the Rails demo. Jig stories. (Done: the helpers, the controls, the fixed clock, the
harness and the property tests. The end-to-end set and the Jig stories move to phase 11.)

### Phase 10: Tooling

The CLI in each language: streams, read, replay, rebuild, snapshot drop, contract, conformance.
`<LedgerInspector>` in Ember: the streams of a page and an entity at each version, through an
admin endpoint. The Event Modeling chart from the contract, drawn with Spline. A Skillsaw skill
that runs an intake like this one for a new component. (Done, without the chart, which moves to phase 15.)

### Phase 11: The demo

The rewards registry in `examples/` on Rails, Django and Node: the classes, the views, the expiry
clock, the transfer process, the scenarios, the demo servers and the demo app. The end-to-end set
on the app, with the server in the page and on the three demo servers. (Done. The Jig stories
moved to phase 15.)

### Phase 12: Site and guide

The landing page by BRAND.md, and the guide. A landing page section on the four idempotence
checks (question 10). A section on the two modes and their HTTP codes. The demo with its server
switch. A page that maps the terms to Eventide, Axon, Marten and DDD. (Done. Ledger in the
family of the Workbench repo is a change in that repo: see revision 14.)

### Phase 13: 1.0

1.0 ships when question 39 is true.

### Phase 14: After 1.0

The Message DB, KurrentDB and DynamoDB adapters. `notify` on PostgreSQL for the hosts. Laravel on Scribe's Laravel command server.
Async Django handlers.

### Phase 15: Other Workbench tools

Each is a branch in its own repo:

- **Scribe:** the client ID in the command, `Location`, `202` with a Dovetail
  topic in place of a polled job, the palette wait on a topic, and undo by a compensating command
  (for example, the undo of `points.redeem` is `points.refund`).
- **Millwork:** the Ledger normalizer for codegen.
- **Dovetail:** the command and entity topics.
- **Benchdog:** a policy adapter for Ledger commands.
- **Lattice:** the statement grid of the demo.
- **Spline:** the Event Modeling chart from the contract. The contract first needs the events that
  each command writes, and the commands that each process sends.
- **Formwright:** forms from the arguments schema of a command, for the admin page of the demo.
- **Jig:** the stories of the demo components, with recorded presenter values and results.
- **Real Enums:** the reason codes.
- The family footer and links in each repo.

## Decisions

1. **The event sourcing runs on the server.** The Ember app is a client, with no projections, no
   handlers and no offline queue.
2. **Ledger has its own code in each language.** It takes the concepts of Eventide, not its gems.
   Each language uses its own idioms.
3. **A Ledger command is a Scribe command.** The Scribe ID is the message type. Scribe gives the
   endpoint, the schema check, the policy and the palette.
4. **Two command modes.** Direct returns `201 Created` with the result. Async returns
   `202 Accepted` with a Dovetail topic. A rejection is a result, not an HTTP error.
5. **Idempotence is enforced.** The runtime does four checks on each command. A handler cannot
   skip them.
6. **Each command goes to a command stream first.** Both modes then have a command position for check 2,
   and the consumer can finish a direct command that a request did not finish.
7. **An entity and its projection are two classes.** The entity has the state and the rules. The
   projection applies events. The store saves the entity as a snapshot.
8. **The client gets presenters and views.** The entity can change with no change to the client.
9. **The SQL table adapter is the reference store in 1.0.** Other stores pass the suite.
10. **Type names are explicit strings.** Class names differ between languages, and a minifier
    changes them.
11. **Time is an input.** Entities take the time as an argument. Commands carry their time.
12. **The rewards registry is the demo, not the product.** The runtime suite uses the small
    account fixture. The demo has its own scenarios.
13. **Each member of a consumer group has its own position stream.** The stream has the member and the
    size in its name. A new group starts at the lowest position of the consumers before it: a message
    can come again, but it is never lost. A group of 0.1 starts at its shared position, and the
    operator decides about the messages that it lost before.

## Risks and open items

- **Late commits in SQL tables.** Two transactions can commit out of order. A consumer can then
  skip a message. Decided in phase 2: a lock on the category until the transaction ends, as in
  Message DB (`pg_advisory_xact_lock` on Postgres, a row lock in a lock table on MySQL; SQLite has one writer).
  The cost: the writes of one category are serial. See [sql-table.md](sql-table.md).
- **Scribe protocol.** Scribe uses JSON:API and polls jobs for long commands. Ledger needs
  `202` with a topic, the client ID in the command, and undo by a compensating command. See
  [scribe-changes.md](scribe-changes.md).
- **Dovetail topics.** Confirm the name, the payload and the authorization of a Dovetail topic
  before Phase 3. A user must not get the topic of an entity that the policy hides.
- **The time limit of `run()`.** Choose the time that `run()` waits on a topic before it returns
  `pending`. Proposal: 10 seconds, a setting of each command.
- **One hash for consumer groups.** Ruby, Python and Node must give the same hash for a stream
  ID. The suite has fixed vectors.
- **Names.** Check `ledger-rails`, `ledger-py-core`, `ledger-django`, `ledger-fastapi` and
  `@ledger-ts` on the three registries before the first publish.
- **Personal data.** Events have IDs only, with no names or emails. A delete request then removes
  the record of the person in the app, not the events.
- **Scope.** Three servers on three databases is a large 1.0. The order of the phases puts Rails
  and the Ember client first, so 0.x is useful early.
