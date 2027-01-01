# frozen_string_literal: true

require "test_helper"
require "timeout"

# The parts of the core that the conformance suites do not reach.
class CoreTest < Minitest::Test
  class Marked < Ledger::Event
    type "test.marked"
    attribute :name, :string
  end

  class Label
    include Ledger::Attributes

    attribute :text, :string
  end

  class Board < Ledger::Entity
    attribute :title, :string
    attribute :marks, :json, default: -> { {} }
  end

  class BoardProjection < Ledger::Projection
    entity Board
    apply(Marked) { |marked| entity.marks[marked.name] = [true] }
  end

  def board_store(messages)
    store = Ledger::Stores::Memory.new
    store.write(messages, "board-1")
    Ledger::Store.new(message_store: store, projection: BoardProjection, category: "board")
  end

  def test_a_json_attribute_of_a_cached_entity_does_not_change_outside_the_cache
    boards = board_store([Marked.new(name: "a").to_message_data, Marked.new(name: "b").to_message_data])
    first, = boards.fetch("1")
    first.marks["a"] << "changed by a handler"
    again, = boards.fetch("1")
    assert_equal({ "a" => [true], "b" => [true] }, again.marks)
    assert_equal([%w[a], %w[a b]], boards.replay("1").map { |_message, entity| entity.marks.keys })
  end

  def test_a_string_of_a_copy_is_its_own_string
    board = Board.new(title: +"one")
    board.copy.title << " two"
    assert_equal "one", board.title
  end

  class Parcel
    include Ledger::Attributes

    attribute :label, Label, default: Label.new(text: "a")
    attribute :tags, :json, default: { "list" => [] }
    attribute :note, :string, default: +""
  end

  def test_each_instance_has_its_own_copy_of_a_default
    first = Parcel.new
    first.label.text = "b"
    first.tags["list"] << "x"
    first.note << "y"
    assert_equal(["a", { "list" => [] }, ""], Parcel.new.then { |parcel| [parcel.label.text, parcel.tags, parcel.note] })
  end

  def test_a_message_from_the_memory_store_is_a_copy
    store = Ledger::Stores::Memory.new
    message = Ledger::MessageData.new(id: "m1", type: "A", data: { "list" => [] }, metadata: { "causationMessageId" => "c" })
    store.write([message], "a-1")
    reads = { read_stream: ["a-1"], read_category: ["a"], last_message: ["a-1"], message_by_id: ["m1"], read_by_causation: ["c"] }
    reads.each do |name, arguments|
      message = [store.public_send(name, *arguments)].flatten.first
      message.data["list"] << name
      message.metadata["changed"] = true
    end
    message = store.message_by_id("m1")
    assert_equal [{ "list" => [] }, { "causationMessageId" => "c" }], [message.data, message.metadata]
  end

  def test_a_nested_transaction_of_the_memory_store_that_fails_keeps_no_write
    store = Ledger::Stores::Memory.new
    write = ->(type, **options) { store.write([Ledger::MessageData.new(type: type)], "t-1", **options) }
    result = store.transaction do
      write.call("Before")
      assert_raises(RuntimeError) do
        store.transaction do
          write.call("Inner")
          raise "failed"
        end
      end
      write.call("After", expected_version: 0)
    end
    assert_equal 1, result
    assert_equal %w[Before After], store.read_stream("t-1").map(&:type)
  end

  # As in the Active Record store: only an error drops the writes of a savepoint.
  def test_a_nested_transaction_of_the_memory_store_that_stops_early_keeps_its_writes
    store = Ledger::Stores::Memory.new
    write = ->(type) { store.write([Ledger::MessageData.new(type: type)], "t-1") }
    store.transaction do
      store.transaction { write.call("Break") && break }
      catch(:done) { store.transaction { write.call("Throw") && throw(:done) } }
    end
    assert_equal %w[Break Throw], store.read_stream("t-1").map(&:type)
  end

  def test_a_command_with_no_entity_id_is_not_sent
    store = Ledger::Stores::Memory.new
    runtime = AccountFixture.runtime(store)
    [{ "customerId" => "c1" }, { "accountId" => "", "customerId" => "c1" }].each do |data|
      error = assert_raises(Ledger::ConfigurationError) { runtime.send_command("account.open", data: data) }
      assert_match(/has no account_id\z/, error.message)
    end
    assert_empty store.read_category("account:command")
  end

  class Placed < Ledger::Event
    type "test.placed"
    attribute :at, :time
  end

  def with_zone(zone)
    before = ENV.fetch("TZ", nil)
    ENV["TZ"] = zone
    yield
  ensure
    ENV["TZ"] = before
  end

  def test_a_time_with_no_offset_is_in_utc_on_a_server_in_another_zone
    time = Time.utc(2026, 3, 1, 14, 30)
    text = "2026-03-01T14:30:00"
    with_zone("America/Toronto") do
      assert_equal 19, Time.iso8601(text).utc.hour
      assert_equal time, Placed.from_data({ "at" => text }).at
      assert_equal Time.utc(2026, 3, 1, 19, 30), Placed.from_data({ "at" => "#{text}-05:00" }).at
      assert_equal "2026-03-01T14:30:00.125Z", Ledger::Message.format_time("#{text}.125")
      assert_equal time, Ledger::Testing::FixedClock.new(text).now
      assert_equal time, Ledger::Testing::FixedClock.new.set(text)
      command = AccountFixture::Deposit.new(account_id: "a1")
      command.metadata["commandTime"] = text
      assert_equal time, AccountFixture::Handler.new(command, AccountFixture::Account.new).time
    end
  end

  def test_the_stored_form_does_not_change_the_time_that_the_app_gives
    time = Time.new(2026, 3, 1, 9, 30, 0, "-05:00").freeze
    placed = Placed.new(at: time)
    assert_equal "2026-03-01T14:30:00.000000Z", placed.to_data["at"]
    assert_equal "2026-03-01T14:30:00.000Z", Ledger::Message.format_time(time)
    assert_equal Time.utc(2026, 3, 1, 14, 30), Ledger::Testing::FixedClock.new(time).now
    message = Ledger::MessageData.new(type: "A", time: time)
    assert_equal "2026-03-01T14:30:00.000000Z", Ledger::CloudEvents.from(message, source: "s")["time"]
    assert_equal "2026-03-01T14:30:00.000000Z", Ledger::Inspector.message(message)["time"]
    assert_equal(-18_000, time.utc_offset)
  end

  def host = Ledger::Host.new(Ledger::Runtime.new(message_store: Ledger::Stores::Memory.new, handlers: []))

  # The seconds that the block runs. It fails after 3 seconds.
  def seconds(&)
    start = ::Process.clock_gettime(::Process::CLOCK_MONOTONIC)
    Timeout.timeout(3, &)
    ::Process.clock_gettime(::Process::CLOCK_MONOTONIC) - start
  end

  def test_a_stop_ends_the_wait_of_the_host_also_from_a_signal_handler
    running = host
    before = trap("USR1") { running.stop }
    seconds do
      thread = Thread.new do
        sleep 0.05
        ::Process.kill("USR1", ::Process.pid)
      end
      running.run(interval: 60)
      thread.join
    end
  ensure
    trap("USR1", before || "DEFAULT")
  end

  def test_the_host_waits_the_interval_after_a_run_with_no_messages
    running = host
    runs = [{ handled: 1 }, {}, {}]
    running.define_singleton_method(:run_once) do
      counts = runs.shift
      stop if runs.empty?
      counts
    end
    elapsed = seconds { running.run(interval: 0.3) }
    assert_empty runs
    assert_operator elapsed, :>=, 0.29
    assert_operator elapsed, :<, 0.59
  end

  def test_the_late_commit_step_fails_and_does_not_wait_when_its_transaction_fails
    store = Ledger::Stores::Memory.new
    def store.transaction = raise("no connection")
    runner = Ledger::Conformance::StoreRunner.new(store)
    error = assert_raises(RuntimeError) do
      seconds { runner.run("steps" => [{ "late_commit" => { "category" => "a" } }]) }
    end
    assert_equal "no connection", error.message
  end

  def test_the_json_of_a_result_has_the_reason_also_when_it_is_nil
    json = Ledger::Result.new(command_id: "c1", status: :accepted).as_json
    assert_equal({ "commandId" => "c1", "status" => "accepted", "reason" => nil, "replayed" => false, "events" => [] }, json)
  end
end
