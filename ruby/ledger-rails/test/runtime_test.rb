# frozen_string_literal: true

require "test_helper"

# The store, the consumer, the runtime and the host: the paths that the conformance suites do not reach.
class RuntimeTest < Minitest::Test
  Memory = Ledger::Stores::Memory
  Message = Ledger::MessageData

  # A memory store that keeps the arguments of each read.
  class LoggedStore < Memory
    attr_reader :reads

    def initialize
      super
      @reads = []
    end

    def read_stream(stream_name, position: 0, batch_size: 1000)
      @reads << [stream_name, position]
      super
    end

    def read_category(category, position: 1, **options)
      @reads << [category, position]
      super
    end
  end

  def messages(count, type = "A", **values) = Array.new(count) { |n| Message.new(type: type, data: { "n" => n }, **values) }

  # The consumer

  def consumer(store, **options) = Ledger::Consumer.new(message_store: store, category: "a", name: "c", **options)

  def positions(store) = store.read_stream("a:position-c").map { |message| message.data["position"] }

  def test_a_consumer_writes_its_position_after_each_interval_and_at_the_end
    store = LoggedStore.new
    store.write(messages(5), "a-1")
    seen = []
    counts = consumer(store, batch_size: 2, position_interval: 2).run_once do |message|
      seen << message.data["n"]
      message.data["n"].even? ? :handled : :ignored
    end
    assert_equal [[0, 1, 2, 3, 4], { handled: 3, ignored: 2 }], [seen, counts]
    assert_equal [2, 4, 5], positions(store)
    assert_equal [["a", 1], ["a", 3], ["a", 5]], store.reads.first(3)
    assert_equal({}, consumer(store).run_once { flunk })
    assert_equal [2, 4, 5], positions(store)
  end

  def test_a_consumer_does_not_write_the_same_position_again
    store = Memory.new
    store.write(messages(4), "a-1")
    consumer(store, position_interval: 2, batch_size: 4).run_once { :handled }
    assert_equal [2, 4], positions(store)
  end

  def test_a_consumer_stops_before_an_unfinished_message
    store = Memory.new
    store.write(messages(4), "a-1")
    run = lambda do |stop, interval|
      seen = []
      counts = consumer(store, position_interval: interval).run_once do |message|
        seen << message.data["n"]
        message.data["n"] == stop ? :unfinished : :handled
      end
      [seen, counts, positions(store)]
    end
    assert_equal [[0], { unfinished: 1 }, []], run.call(0, 100)
    assert_equal [[0, 1], { handled: 1, unfinished: 1 }, [1]], run.call(1, 100)
    assert_equal [[1, 2, 3], { handled: 2, unfinished: 1 }, [1, 3]], run.call(3, 2)
    assert_equal [[3], { handled: 1 }, [1, 3, 4]], run.call(9, 100)
  end

  def test_a_consumer_keeps_no_position_when_the_block_fails
    store = Memory.new
    store.write(messages(3), "a-1")
    assert_raises(RuntimeError) { consumer(store).run_once { |message| message.data["n"] == 2 ? raise("x") : :handled } }
    assert_equal [], positions(store)
  end

  # The store

  class Counted < Ledger::Event
    type "Counted"
    attribute :n, :integer
  end

  class Total < Ledger::Entity
    snapshot every: 3
    attribute :sum, :integer, default: 0
  end

  class TotalProjection < Ledger::Projection
    entity Total
    apply(Counted) { |counted| entity.sum += counted.n }
  end

  def totals(store, **options)
    Ledger::Store.new(message_store: store, projection: TotalProjection, category: :big_total, **options)
  end

  def fetched(store, **options)
    entity, version, info = store.fetch("1", **options)
    [entity.sum, version, info.snapshot_used, info.snapshot_version]
  end

  def snapshots(store) = store.read_stream("bigTotal:snapshot-1").map { |message| message.data["version"] }

  def test_the_store_reads_in_batches
    store = LoggedStore.new
    store.write(messages(5, "Counted"), "bigTotal-1")
    reader = totals(store, batch_size: 2, snapshots: false)
    assert_equal [10, 4, false, nil], fetched(reader)
    assert_equal([0, 2, 4].map { |position| ["bigTotal-1", position] }, store.reads)
    store.write(messages(3, "Counted"), "bigTotal-1")
    store.reads.clear
    assert_equal [13, 7, false, nil], fetched(reader)
    assert_equal([4, 6, 8].map { |position| ["bigTotal-1", position] }, store.reads)
    assert_equal([0, 1, 3, 6, 10, 10, 11, 13], reader.replay("1").map { |_message, entity| entity.sum })
    assert_equal((0..7).to_a, reader.replay("1").map { |message, _entity| message.position })
    assert_equal [], reader.replay("2")
  end

  def test_a_stream_with_no_messages_has_no_version_and_no_cache_entry
    store = totals(Memory.new)
    assert_equal [0, nil, false, nil], fetched(store)
    assert_nil store.cache.get("bigTotal-1")
  end

  def test_the_store_writes_and_reads_a_snapshot
    store = LoggedStore.new
    store.write(messages(2, "Counted"), "bigTotal-1")
    reader = totals(store)
    assert_equal [1, 1, false, nil], fetched(reader)
    store.write(messages(1, "Counted"), "bigTotal-1")
    assert_equal [1, 2, false, 2], fetched(reader)
    assert_equal [2], snapshots(store)
    store.reads.clear
    assert_equal [1, 2, true, 2], fetched(totals(store))
    assert_equal([["bigTotal-1", 3], ["bigTotal-1", 2]], store.reads)
    fresh = totals(store)
    2.times { assert_equal 2, fetched(fresh)[1] }
    store.write(messages(2, "Counted"), "bigTotal-1")
    assert_equal [[2, 4, false, 2], [2, 4, true, 2], [2, 4, false, nil]],
                 [fetched(fresh), fetched(totals(store)), fetched(totals(store), snapshots: false)]
    assert_equal [2], snapshots(store)
  end

  def test_another_schema_version_does_not_use_or_write_a_snapshot
    store = Memory.new
    store.write(messages(3, "Counted"), "bigTotal-1")
    assert_equal [3, 2, false, nil], fetched(totals(store), schema_version: 2)
    assert_equal [], snapshots(store)
    fetched(totals(store))
    assert_equal [3, 2, false, nil], fetched(totals(store), schema_version: 2)
    assert_equal [3, 2, false, nil], fetched(totals(store), snapshots: false, use_cache: false)
    assert_equal [2], snapshots(store)
  end

  def test_a_stale_cache_entry_is_not_used
    store = Memory.new
    reader = totals(store, snapshots: false)
    store.write(messages(3, "Counted"), "bigTotal-1")
    assert_equal 3, fetched(reader).first
    store.clear!
    assert_equal [0, nil, false, nil], fetched(reader)
    assert_nil reader.cache.get("bigTotal-1")
    store.write(messages(3, "Counted"), "bigTotal-1")
    fetched(reader)
    store.clear!
    store.write([Message.new(type: "Counted", data: { "n" => 7 })] * 1 + messages(3, "Counted"), "bigTotal-1")
    assert_equal [10, 3, false, nil], fetched(reader)
  end

  def test_a_fetch_with_no_cache_keeps_the_cache
    store = Memory.new
    store.write(messages(1, "Counted"), "bigTotal-1")
    reader = totals(store)
    fetched(reader, use_cache: false)
    assert_nil reader.cache.get("bigTotal-1")
  end

  def test_a_snapshot_that_the_store_refuses_gives_a_warning
    store = Memory.new
    store.write(messages(3, "Counted"), "bigTotal-1")
    def store.write(*) = raise(Ledger::ExpectedVersionError, "refused")
    _out, err = capture_io { assert_equal [3, 2, false, 2], fetched(totals(store)) }
    assert_equal "[ledger] the snapshot of bigTotal-1 was not written: refused\n", err
  end

  def test_the_command_position_is_the_last_position_of_the_command_stream
    store = Memory.new
    cause = lambda do |stream, position|
      Message.new(type: "Counted", data: { "n" => 1 },
                  metadata: { "causationMessageStreamName" => stream, "causationMessagePosition" => position }.compact)
    end
    store.write([cause.call("bigTotal:command-1", 4), cause.call("bigTotal:command-1", 2),
                 cause.call("bigTotal:command-2", 9), cause.call("bigTotal:command-1", nil)], "bigTotal-1")
    entity, = totals(store).fetch("1")
    assert_equal [4, 4], [entity.command_position, entity.sum]
    assert_equal 4, totals(store).fetch("1").first.command_position
  end

  def test_the_cache_drops_the_oldest_entry
    cache = Ledger::Cache.new(limit: 2)
    %w[a b].each { |name| cache.put(name, Total.new(sum: 1), 0, nil, name) }
    cache.get("a")
    cache.put("c", Total.new(sum: 2), 3, 1, "x")
    assert_nil cache.get("b")
    entry = cache.get("c")
    assert_equal [2, 3, 1, "x"], [entry.entity.sum, entry.version, entry.snapshot_version, entry.last_id]
    assert_equal "a", cache.get("a").last_id
  end

  # The runtime

  def runtime(store = Memory.new, **options) = AccountFixture.runtime(store, **options)

  def open_account(runtime, id = "a1", **options)
    runtime.send_command("account.open", data: { "accountId" => id, "customerId" => "c" }, **options)
  end

  def test_a_command_that_has_a_conflict_each_time_is_unfinished
    runtime = runtime(max_attempts: 2)
    runtime.before_entity_write = ->(stream) { runtime.message_store.write(messages(1, "Other"), stream) }
    result = open_account(runtime, id: "m1")
    assert_equal [:unfinished, 2, []], [result.status, result.attempts, result.events]
    command = runtime.message_store.message_by_id("m1")
    assert_equal :unfinished, runtime.consume_command(command)
    runtime.before_entity_write = nil
    assert_equal %i[handled skipped], Array.new(2) { runtime.consume_command(command) }
    assert_equal :ignored, runtime.consume_command(Message.new(type: "other", stream_name: "account:command-a1", position: 9))
  end

  def test_a_command_that_its_stream_does_not_have
    message = Message.new(type: "account.touch", stream_name: "account:command-a1", position: 9)
    assert_equal :handled, runtime.consume_command(message)
  end

  def test_a_command_first_handles_the_earlier_commands_of_its_entity
    runtime = runtime()
    assert_equal :pending, open_account(runtime, id: "m1", mode: "async").status
    result = runtime.send_command(AccountFixture::Touch.new(account_id: "a1"))
    assert_equal [:accepted, 2], [result.status, result.attempts]
    assert_equal :accepted, runtime.result("m1").status
  end

  def test_the_metadata_of_a_command
    runtime = runtime(clock: -> { Time.utc(2026, 1, 1) })
    open_account(runtime, id: "m1", metadata: { userId: "u" })
    open_account(runtime, id: "m2", metadata: { "commandTime" => "2025-01-01T01:00:00+01:00" })
    assert_equal [{ "userId" => "u", "commandTime" => "2026-01-01T00:00:00.000Z" },
                  { "commandTime" => "2025-01-01T00:00:00.000Z" }],
                 %w[m1 m2].map { |id| runtime.message_store.message_by_id(id).metadata }
    replay = open_account(runtime, id: "m1")
    assert_equal [true, :accepted], [replay.replayed, replay.status]
    assert_equal :not_found, runtime.result("none").status
  end

  def test_a_command_that_no_handler_has
    error = assert_raises(Ledger::UnknownMessageType) { runtime.send_command("other") }
    assert_equal "No handler handles the command other", error.message
    error = assert_raises(Ledger::ConfigurationError) { runtime.store_for("other") }
    assert_equal "No handler has the category other", error.message
    assert_same(*runtime.then { |found| [found.store_for(:account), found.store_for("account")] })
  end

  # `max_attempts` is 1, so the second attempt runs in the next send.
  def test_a_reservation_of_the_same_command_is_not_a_duplicate
    runtime = runtime(max_attempts: 1)
    open_account(runtime)
    deposit = { "accountId" => "a1", "depositId" => "d1", "amount" => 5 }
    runtime.before_entity_write = ->(stream) { runtime.message_store.write(messages(1, "Other"), stream) }
    assert_equal :unfinished, runtime.send_command("account.deposit", data: deposit, id: "m1").status
    runtime.before_entity_write = nil
    assert_equal :handled, runtime.consume_command(runtime.message_store.message_by_id("m1"))
    assert_equal :accepted, runtime.result("m1").status
    second = runtime.send_command("account.deposit", data: deposit, id: "m2")
    assert_equal [:rejected, "duplicate_reference", ["DepositRejected"]],
                 [second.status, second.reason, second.events.map(&:type)]
    marker = runtime.message_store.last_message("depositReference-d1")
    assert_equal [{ "commandId" => "m1", "commandType" => "account.deposit" }, "m1"], [marker.data, marker.causation_id]
  end

  def test_the_events_and_the_marker_follow_the_command
    runtime = runtime()
    open_account(runtime, id: "m1", metadata: { "userId" => "u" })
    open_account(runtime, id: "m2")
    stored = runtime.message_store.read_stream("account-a1")
    assert_equal %w[AccountOpened ledger.handled OpenRejected ledger.handled], stored.map(&:type)
    assert_equal({ "commandId" => "m1", "commandType" => "account.open", "status" => "accepted" }, stored[1].data)
    assert_equal({ "commandId" => "m2", "commandType" => "account.open", "status" => "rejected",
                   "reason" => "already_open" }, stored[3].data)
    assert_equal([["m1", "account:command-a1", 0, "u"]] * 2, stored.first(2).map do |message|
      message.metadata.values_at("causationMessageId", "causationMessageStreamName", "causationMessagePosition", "userId")
    end)
  end

  class Listed < Ledger::View
    view_name :listed
    reads :a, :b
    apply(Counted) { |counted| Listed.list << counted.n }

    def self.list = @list ||= []

    def self.clear = list.clear
  end

  class ListedInline < Listed
    view_name :listed_inline
    mode :inline
    reads :a, :b
    apply(Counted) { |counted| Listed.list << counted.n }
  end

  def test_a_rebuild_reads_each_batch_of_each_category
    store = LoggedStore.new
    runtime = Ledger::Runtime.new(message_store: store, handlers: [], views: [Listed, ListedInline])
    store.write(messages(1500, "Counted") + messages(1), "a-1")
    assert_equal 1500, runtime.rebuild_view("listed_inline")
    assert_nil store.last_message("a:position-listed_inline")
    store.reads.clear
    assert_equal 1500, runtime.rebuild_view(:listed)
    assert_equal [["a", 1], ["a", 1001], ["b", 1]], store.reads
    assert_equal (0...1500).to_a, Listed.list
    assert_equal([1501, 0], %w[a b].map { |name| store.last_message("#{name}:position-listed").data["position"] })
    assert_raises(Ledger::ConfigurationError) { runtime.rebuild_view(:other) }
  end

  # A store with no transactions.
  class PlainStore
    def initialize = @store = Memory.new

    %i[write read_stream read_category last_message message_by_id read_by_causation].each do |name|
      define_method(name) { |*args, **options| @store.public_send(name, *args, **options) }
    end
  end

  def test_a_store_with_no_transactions
    store = PlainStore.new
    store.write(messages(2, "Counted"), "a-1")
    Listed.clear
    assert_equal 2, Ledger::Runtime.new(message_store: store, handlers: [], views: [Listed]).rebuild_view(:listed)
    error = assert_raises(Ledger::ConfigurationError) do
      Ledger::Runtime.new(message_store: store, handlers: [], views: [Listed, ListedInline])
    end
    assert_equal "Inline views need a message store with transactions", error.message
  end

  class Tick < Ledger::Clock
    clock_name :tick
    every 60

    def tick(_now) = send_command(AccountFixture::Touch.new(account_id: "a1"))
  end

  def test_the_host_adds_the_commands_of_a_clock_to_its_counts
    now = Time.utc(2026, 1, 1)
    host = Ledger::Host.new(Ledger::Runtime.new(message_store: Memory.new, handlers: [AccountFixture::Handler],
                                                clocks: [Tick], clock: -> { now }))
    assert_equal({ sent: 1 }, host.run_once)
    assert_equal({ skipped: 1 }, host.run_once)
    assert_equal({}, host.run_once)
    now += 60
    assert_equal 1, host.run_once[:sent]
  end

  # The memory store

  def test_a_nested_transaction_of_the_memory_store_gives_the_value_of_its_block
    store = Memory.new
    value = store.transaction { store.transaction { store.write(messages(2), "a-1") } }
    assert_equal [1, 1], [value, store.stream_version("a-1")]
  end

  def test_the_memory_store_checks_all_the_writes_of_a_transaction
    store = Memory.new
    ids = %w[x x].map { |id| Message.new(id: id, type: "A") }
    assert_raises(Ledger::DuplicateMessageIdError) { store.write(ids, "a-1") }
    assert_equal(-1, store.write([], "a-1"))
    store.transaction do
      assert_equal 0, store.write(ids.first(1), "a-1", expected_version: -1)
      assert_equal 1, store.write(messages(1), "a-1", expected_version: 0)
      error = assert_raises(Ledger::ExpectedVersionError) { store.write(messages(1), "a-1", expected_version: 0) }
      assert_equal "The version of a-1 is 1, not 0", error.message
      error = assert_raises(Ledger::DuplicateMessageIdError) { store.write(ids.first(1), "b-1") }
      assert_equal "The message ID x is already in the message store", error.message
      assert_raises(Ledger::ExpectedVersionError) { store.write(messages(1), "b-1", expected_version: 0) }
      assert_nil store.stream_version("a-1")
    end
    assert_equal([[0, 1], [1, 2]], store.read_stream("a-1").map { |message| [message.position, message.global_position] })
    assert_raises(Ledger::ExpectedVersionError) { store.write(messages(1), "a-1", expected_version: -1) }
    assert_equal 1, store.read_stream("a-1").map(&:time).uniq.size
  end
end
