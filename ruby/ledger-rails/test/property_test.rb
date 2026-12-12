# frozen_string_literal: true

require "test_helper"

# Random command sequences on the account fixture (docs/plan.md, the runtime suite). After each
# sequence:
#
# - the entity from the snapshots equals the entity from the full stream,
# - the entity equals a model of the rules,
# - a second run of each command writes nothing and replays the first result.
#
# LEDGER_PROPERTY_SEED=<n> runs one seed. LEDGER_PROPERTY_RUNS=<n> changes the count of seeds.
class PropertyTest < Minitest::Test
  ACCOUNTS = 2
  COMMANDS = 60

  # The rules of fixture.md, with no message store. Commands are handled in the order of the
  # runtime: an async command waits for the consumer, or for a direct command of its account.
  class Model
    Account = Struct.new(:status, :balance)

    attr_reader :results

    def initialize
      @accounts = Hash.new { |hash, key| hash[key] = Account.new(nil, 0) }
      @references = {}
      @pending = []
      @results = {}
    end

    def account(id) = @accounts[id]

    def send_command(command_id, type, data, mode)
      @pending << [command_id, type, data]
      return if mode == :async

      account_id = data["accountId"]
      mine, @pending = @pending.partition { |(_id, _type, other)| other["accountId"] == account_id }
      mine.each { |command| handle(*command) }
    end

    def consume
      @pending.each { |command| handle(*command) }
      @pending = []
    end

    private

    def handle(command_id, type, data)
      @results[command_id] = apply(command_id, type, data)
    end

    # Gives the expected status and reason.
    def apply(command_id, type, data)
      account = @accounts[data["accountId"]]
      case type
      when "account.open"
        return %i[rejected already_open] if account.status

        account.status = "open"
      when "account.deposit"
        owner = (@references[data["depositId"]] ||= command_id)
        return %i[rejected duplicate_reference] if owner != command_id
        return %i[rejected not_open] unless account.status == "open"

        account.balance += data["amount"]
      when "account.withdraw"
        return %i[rejected not_open] unless account.status == "open"
        return %i[rejected insufficient_funds] if account.balance < data["amount"]

        account.balance -= data["amount"]
      when "account.close"
        return %i[rejected not_open] unless account.status == "open"
        return %i[rejected balance_not_zero] unless account.balance.zero?

        account.status = "closed"
      end
      [:accepted, nil]
    end
  end

  def seeds
    return [Integer(ENV["LEDGER_PROPERTY_SEED"])] if ENV["LEDGER_PROPERTY_SEED"]

    (1..Integer(ENV.fetch("LEDGER_PROPERTY_RUNS", "25"))).to_a
  end

  def test_random_command_sequences
    seeds.each { |seed| run_sequence(seed) }
  end

  private

  def run_sequence(seed)
    random = Random.new(seed)
    store = Ledger::Stores::Memory.new
    runtime = AccountFixture.runtime(store)
    model = Model.new
    ids = Array.new(ACCOUNTS) { |index| "p#{seed}-#{index}" }
    sent = []

    COMMANDS.times do
      if !sent.empty? && random.rand < 0.1
        command_id, type, data, = sent[random.rand(sent.size)]
        result = runtime.send_command(type, data: data, id: command_id)
        assert result.replayed, "seed #{seed}: a second send of #{command_id} is not a replay"
        next
      end

      command_id = SecureRandom.uuid
      type, data = random_command(random, ids)
      mode = random.rand < 0.3 ? :async : :direct
      model.send_command(command_id, type, data, mode)
      runtime.send_command(type, data: data, id: command_id, mode: mode)
      sent << [command_id, type, data]
      next unless random.rand < 0.15

      model.consume
      consume(runtime, store)
    end
    model.consume
    consume(runtime, store)

    sent.each do |command_id, _type, _data|
      result = runtime.result(command_id)
      status, reason = model.results.fetch(command_id)
      assert_equal [status, reason&.to_s], [result.status, result.reason], "seed #{seed}: the result of #{command_id}"
    end

    ids.each { |id| check_entity(seed, store, model, id) }
    check_second_run(seed, runtime, store, sent, ids)
  end

  def random_command(random, ids)
    id = ids[random.rand(ids.size)]
    case random.rand(100)
    when 0...10 then ["account.open", { "accountId" => id, "customerId" => "c" }]
    when 10...55
      amount = random.rand(1..50)
      amount += 1 if amount == 13 # The fixture view fails on a deposit of 13.
      ["account.deposit", { "accountId" => id, "depositId" => "d#{random.rand(30)}", "amount" => amount }]
    when 55...85
      ["account.withdraw", { "accountId" => id, "withdrawalId" => SecureRandom.uuid, "amount" => random.rand(1..60) }]
    when 85...92 then ["account.close", { "accountId" => id }]
    else ["account.touch", { "accountId" => id }]
    end
  end

  def consume(runtime, store)
    Ledger::Consumer.new(message_store: store, category: "account:command", name: "property")
                    .run_once { |message| runtime.consume_command(message) }
  end

  def check_entity(seed, store, model, id)
    fresh = Ledger::Store.new(message_store: store, projection: AccountFixture::Projection, category: "account")
    with_snapshots, = fresh.fetch(id, use_cache: false)
    full, = fresh.fetch(id, use_cache: false, snapshots: false)
    assert_equal full.to_data, with_snapshots.to_data, "seed #{seed}: the snapshot entity of #{id}"
    assert_equal full.command_position, with_snapshots.command_position, "seed #{seed}: the command position of #{id}"

    account = model.account(id)
    assert_equal [account.status, account.balance], [full.status, full.balance], "seed #{seed}: the model of #{id}"
    assert_operator full.balance, :>=, 0
  end

  def check_second_run(seed, runtime, store, sent, ids)
    streams = ids.flat_map { |id| ["account-#{id}", "account:command-#{id}"] }
    before = streams.to_h { |stream| [stream, store.stream_version(stream)] }
    sent.each do |command_id, type, data|
      first = runtime.result(command_id)
      again = runtime.send_command(type, data: data, id: command_id)
      assert again.replayed, "seed #{seed}: the second run of #{command_id} is not a replay"
      assert_equal [first.status, first.reason], [again.status, again.reason]
    end
    after = streams.to_h { |stream| [stream, store.stream_version(stream)] }
    assert_equal before, after, "seed #{seed}: a second run of the commands wrote messages"
  end
end
