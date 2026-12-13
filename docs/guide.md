# The Ledger guide

Ledger is event sourcing for Ember apps. The server does the work, in classes: Rails, Django,
FastAPI or Node. The Ember app is a client. It runs commands, reads presenters and views, and
waits on [Dovetail](https://ember-workbench.dev/dovetail/) topics for the results. Commands run
through [Scribe](https://ember-workbench.dev/scribe/).

Status: 0.x, in development. The plan, with each decision and its reason, is
[the plan](plan.md).

## The parts

- A **command** asks for a change. A **handler** reads an **entity** and writes **events**, or
  rejects the command with a rejection event.
- A **projection** applies events to an entity. The **store** reads an entity from its cache, its
  last **snapshot** and the events after it.
- Each entity has a **stream**, `<category>-<id>`, for example `pointsAccount-ada+cafe`. The
  commands of a category go in the command streams, `<category>:command-<id>`.
- A **presenter** gives the data of an entity to the Ember app, with a policy.
- A **consumer** reads a category of streams in order. It runs handlers, views and processes.
- A **view** is a table of the app that events change. A **process** handles events and sends
  commands. A **clock** sends commands one time in each interval. The **host** runs the consumers
  and the clocks. See [views, processes and clocks](views-and-processes.md).
- Each command goes through four idempotence checks: the message ID, the command position (a
  `ledger.handled` marker in the entity stream), reservation streams for business keys, and the
  expected version of each write.
- A command has a **mode**. In direct mode, the request runs the handler. In async mode, the host
  runs it, and the result comes on a topic. See [HTTP and topics](http.md).

[The terms](terms.md) page gives the nearest terms in Eventide, Axon, Marten and DDD.

## Choose a server package

| Server  | Package             | Page                                          |
| ------- | ------------------- | --------------------------------------------- |
| Rails   | `ledger-rails`      | [Rails](../ruby/ledger-rails/README.md)       |
| Django  | `ledger-django`     | [Django](../python/ledger-django/README.md)   |
| FastAPI | `ledger-fastapi`    | [FastAPI](../python/ledger-fastapi/README.md) |
| Node    | `@ledger-ts/server` | [Node](../packages/server/README.md)          |

Django and FastAPI use the classes of `ledger-core`: see
[the Python core](../python/ledger-core/README.md). The Ember app uses `@ledger-ts/ember`: see
[the Ember client](../packages/ember/README.md).

The packages use one table, `ledger_messages`, with one stored form. A Rails app, a Django app and
a Node worker can use the same table. See [the SQL table](sql-table.md).

## Install

The packages are not on RubyGems, PyPI or npm yet. Until the first release, clone the repository
next to your app, and use its folders as path dependencies.

```sh
git clone https://github.com/ember-workbench/ledger.git
```

Rails:

```ruby
# Gemfile
gem "ledger-rails", path: "../ledger/ruby/ledger-rails"
```

Django or FastAPI (`ledger-django` and `ledger-fastapi` need `ledger-core`):

```sh
pip install -e ../ledger/python/ledger-core -e ../ledger/python/ledger-django
```

Node and the Ember app. The packages give their `dist` folder, so build them first:

```sh
(cd ../ledger && pnpm install && pnpm --filter @ledger-ts/server --filter @ledger-ts/ember build)
pnpm add ../ledger/packages/server    # the server
pnpm add ../ledger/packages/ember     # the Ember app
```

Then follow the page of your server package, and the page of the Ember client.

## The path of one command

1. The Ember app calls `ledger.run(command, arguments, context)`. The client sends
   `POST /scribe/command-runs` with a client ID in `X-Command-Client-Id`.
2. Scribe checks the policy (`403`) and the arguments (`422`). Ledger writes nothing when a check
   fails.
3. In direct mode, the handler reads the entity and writes events or a rejection, with a
   `ledger.handled` marker, in one transaction. In async mode, the request writes only the
   command, and the host handles it.
4. Ledger publishes the result on `ledger.command.<command id>`, and the change of the entity on
   `ledger.entity.<stream name>`.
5. `run()` gives the result. Each `entity()` of the changed entity reads its presenter again.

## The demo

The demo is a rewards points registry: members earn, redeem and hold points, points expire, and an
admin adjusts points and sees the liability. It has the same domain in Ruby, Python and
TypeScript, and an Ember app that can use each server. See [the demo](../examples/rewards/README.md).

## Tests and tools

- [Testing](testing.md): the test kits of each server package.
- [The command line](cli.md): the commands of each package, and the inspector.
- [The conformance suites](../conformance/README.md): the store suite and the runtime suite.
