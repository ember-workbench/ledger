# ledger-rails

The Ruby core and the Rails engine of [Ledger](../../README.md): event sourcing on the server, in
classes, for Ember apps. Commands run through [Scribe](https://rubygems.org/gems/scribe-rails).

Status: 0.x, in development.

## Install

```ruby
# Gemfile
gem "ledger-rails"
```

```ruby
# db/migrate/20261212000000_create_ledger_messages.rb
class CreateLedgerMessages < ActiveRecord::Migration[8.1]
  def up = Ledger::Stores::ActiveRecord::Schema.create(self)
  def down = Ledger::Stores::ActiveRecord::Schema.drop(self)
end
```

```ruby
# config/initializers/ledger.rb
Ledger::Rails.configure do |config|
  config.handlers = ["Points::Handler"]
  config.presenters = ["Points::PRESENTER"]
  config.views = ["Points::Balances"]       # Ledger::View classes
  config.processes = []                     # Ledger::Process classes
  config.clocks = []                        # Ledger::Clock classes
  config.publisher = Ledger::Rails::DovetailPublisher.new # without Dovetail: no topics
end

# config/routes.rb
mount Scribe::Rails::Engine => "/scribe"
mount Ledger::Rails::Engine => "/ledger"
```

Run the host in its own process: `bin/rails ledger:consume`. Its consumers handle the async
commands, finish the direct commands that a request did not finish, and run the async views and
the processes. It also runs the clocks. See
[docs/views-and-processes.md](../../docs/views-and-processes.md).

## Classes

```ruby
module Points
  class Account < Ledger::Entity
    snapshot every: 100
    attribute :balance, :integer, default: 0
    attribute :status, :string
  end

  class Credited < Ledger::Event
    type "points.credited"
    attribute :account_id, :string, required: true
    attribute :credit_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class Credit < Ledger::Command
    type "points.credit"                # also the Scribe ID
    title "Credit points"
    id_field :account_id
    entity_from :points_account         # the ID comes from the Scribe context
    policy PointsAccountPolicy, :credit?
    reserve :credit_reference, field: :credit_id, rejection: CreditRejected
    attribute :account_id, :string, required: true
    attribute :credit_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class Projection < Ledger::Projection
    entity Account
    apply(Credited) { |credited| entity.balance += credited.points }
  end

  class Handler < Ledger::Handler
    category :points
    projection Projection

    handle Credit do |command, account|
      next reject(CreditRejected, command, reason: :not_open) unless account.status == "open"

      write Credited.follow(command)
    end
  end

  PRESENTER = Ledger::Presenter.new(:points_account, category: :points, fields: { balance: :integer },
                                                     allowed: ->(user, id) { user.account_ids.include?(id) }) do |account, _at|
    { balance: account.balance }
  end
end
```

In a handler block, `time` is the time of the command: the runtime clock when the command came
in, the same in each attempt. Decide with `time`, not with `Time.now`.

The engine makes a Scribe command class for each command of the handlers. Its arguments schema
comes from the attributes. See [docs/http.md](../../docs/http.md) for the answers and the topics.

## Views, processes and clocks

`Ledger::View` writes a table of the app, inline (in the transaction of the events) or async (in
the host). `Ledger::Process` sends commands when events occur. `Ledger::Clock` sends commands one
time in each interval. See [docs/views-and-processes.md](../../docs/views-and-processes.md).

## Testing

`require "ledger/testing"` gives `Ledger::Testing.handle`, `.project`, `FixedClock`, `Controls`
and `Harness`. See [docs/testing.md](../../docs/testing.md).

## Stores

| Store                              | Use                                              |
| ---------------------------------- | ------------------------------------------------ |
| `Ledger::Stores::Memory`           | Tests and demos.                                 |
| `Ledger::Stores::ActiveRecord`     | One SQL table on PostgreSQL, MySQL or SQLite. See [docs/sql-table.md](../../docs/sql-table.md). |

A new store adapter must pass the store suite. `Ledger::Conformance::StoreRunner` runs it:

```ruby
runner = Ledger::Conformance::StoreRunner.new(MyStore.new)
runner.cases.each { |kase| runner.run(kase) if runner.supported?(kase) }
```

## Tasks

| Task                                     | Does                                                       |
| ---------------------------------------- | ---------------------------------------------------------- |
| `bin/rails ledger:consume`               | Runs the host: the consumers and the clocks.               |
| `bin/rails "ledger:streams[account]"`    | Lists the streams of a category.                           |
| `bin/rails "ledger:read[account-1]"`     | Prints the messages of a stream, or of a category, as JSON lines. |
| `bin/rails "ledger:replay[account-1]"`   | Prints the entity after each message of a stream.          |
| `bin/rails "ledger:rebuild[name]"`       | Clears a view and applies each event again.                |
| `bin/rails "ledger:rewind[name]"`        | Moves the consumers with the name back to the start: each member of a consumer group. Stop each host first. `ledger:rewind[name,1,2]` moves only member 1 of a group of 2. |
| `bin/rails "ledger:snapshots:drop[account]"` | Makes the store ignore the snapshots of a category, or of one entity. |
| `bin/rails ledger:contract`              | Writes `ledger-contract.json` for Millwork codegen. `CONTRACT=<path>` sets the file. |
| `CONFIRM=yes bin/rails ledger:conformance` | Runs the store suite on the database. Use a test database. |

See [docs/cli.md](../../docs/cli.md).

For a consumer group, start one host for each member, from 0:
`bin/rails runner 'Ledger::Rails::Host.new(group_member: 0, group_size: 2).run'`. **A group of ledger-rails 0.1 lost
messages:** see [Upgrade a group of Ledger 0.1](../../docs/views-and-processes.md#upgrade-a-group-of-ledger-01).

## The clock

`config.clock = -> { Time.now.utc }` sets the clock of the runtime. The time of a command comes
from it, so a handler that reads `time` gets it. The default is the system clock. A demo or a
staging app can move the time with it.

## Inspect

`config.inspect_allowed = ->(user) { user&.admin? }` opens the inspect routes to the users that
the policy allows. The default allows no user. `<LedgerInspector>` of `@ledger-ts/ember` reads
them. See [docs/cli.md](../../docs/cli.md).
