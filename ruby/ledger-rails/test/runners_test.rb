# frozen_string_literal: true

require "test_helper"

# The runners of the conformance suites: matching, and the failures that a suite does not have.
class RunnersTest < Minitest::Test
  Failure = Ledger::Conformance::Failure
  Memory = Ledger::Stores::Memory

  def test_mismatch
    [
      [{ "a" => 1 }, { "a" => 1, "b" => 2 }, nil],
      [{ a: 1 }, { "a" => 1 }, nil],
      [{ "a" => nil }, {}, nil],
      [{ "a" => { "b" => 1 } }, { "a" => { "b" => 2 } }, "value.a.b: expected 1, got 2"],
      [{ "a" => 1, "b" => 1 }, { "a" => 2, "b" => 2 }, "value.a: expected 1, got 2"],
      [{ "a" => 1 }, [1], "value: expected an object, got [1]"],
      [{}, nil, "value: expected an object, got nil"],
      [[1, { "a" => 2 }], [1, { "a" => 2, "b" => 3 }], nil],
      [[1, 2], [1, 3], "value[1]: expected 2, got 3"],
      [[1], [1, 2], "value: expected 1 items, got 2: [1, 2]"],
      [[1], 1, "value: expected a list, got 1"],
      [true, 1, "value: expected true, got 1"],
      [1, 1.0, nil],
      [nil, nil, nil],
      [nil, 0, "value: expected nil, got 0"],
      ["a", "b", 'value: expected "a", got "b"']
    ].each do |expected, actual, problem|
      found = Ledger::Conformance::Matching.mismatch(expected, actual)
      problem.nil? ? assert_nil(found) : assert_equal(problem, found)
    end
  end

  def test_check_names_the_step
    Ledger::Conformance::Matching.check!([1], [1], "step 1")
    error = assert_raises(Failure) { Ledger::Conformance::Matching.check!([1], [2], "step 1") }
    assert_equal "step 1[0]: expected 1, got 2", error.message
  end

  WRITE = { "write" => { "stream" => "$cat.a-1", "messages" => [{ "type" => "A" }] } }.freeze

  def store_run(*steps, store: Memory.new) = Ledger::Conformance::StoreRunner.new(store).run("steps" => steps)

  def store_failure(*steps) = assert_raises(Failure) { store_run(*steps) }.message

  def test_the_store_runner_gives_a_failure
    assert_equal "step 1 (write): expected the error expected_version",
                 store_failure(WRITE.merge("raises" => "expected_version"))
    assert_equal "step 2 (write): expected 0, got 1", store_failure(WRITE, WRITE.merge("returns" => 0))
    %w[nothing run object_id time_ago].each do |name|
      assert_equal "The store suite has no operation #{name}", store_failure({ name => {} })
    end
    assert_equal "No message has the ID x",
                 store_failure({ "read_category" => { "category" => "a", "position" => { "after" => "x" } } })
  end

  def test_the_store_runner_does_not_catch_another_error
    store = Memory.new
    def store.stream_version(_stream) = raise(TypeError, "broken")
    error = assert_raises(TypeError) do
      store_run({ "stream_version" => { "stream" => "a-1" }, "raises" => "expected_version" }, store: store)
    end
    assert_equal "broken", error.message
    assert_raises(KeyError) { store_run(WRITE.merge("raises" => "other")) }
    assert_raises(KeyError) { store_run({ "stream_version" => {} }) }
  end

  def test_the_store_runner_gives_the_options_of_a_step_to_the_store
    store = Memory.new
    store.write(Array.new(4) do |index|
      Ledger::MessageData.new(id: "m#{index}", type: "A", metadata: { "correlationStreamName" => "c#{index % 2}-1" })
    end, "a-1")
    read = { "category" => "a", "position" => { "after" => "m0" }, "correlation" => "c1", "batch_size" => 1 }
    store_run(
      { "read_category" => read, "returns" => [{ "id" => "m1" }] },
      { "read_category" => read.merge("position" => 3), "returns" => [{ "id" => "m3" }] },
      { "read_category" => { "category" => "a" }, "returns" => Array.new(4) { |index| { "id" => "m#{index}" } } },
      { "read_stream" => { "stream" => "a-1", "position" => 2, "batch_size" => 1 }, "returns" => [{ "id" => "m2" }] },
      { "message_by_id" => { "id" => "none" }, "returns" => nil },
      { "last_message" => { "stream" => "none-1" }, "returns" => nil },
      { "time_of" => { "id" => "none" }, "returns" => { "within_seconds_of_now" => nil } },
      { "time_of" => { "id" => "m0" }, "returns" => { "utc" => true, "within_seconds_of_now" => 60 } },
      store: store
    )
  end

  def runtime_run(*steps, clock: nil)
    Ledger::Conformance::RuntimeRunner.new(store: Memory.new, runtime: ->(store) { AccountFixture.runtime(store) },
                                           projection: AccountFixture::Projection, clock: clock).run("steps" => steps)
  end

  def runtime_failure(*steps) = assert_raises(Failure) { runtime_run(*steps) }.message

  RAW = { "write_raw" => { "stream" => "$cat.a-1", "type" => "Raw" } }.freeze
  OPEN = { "type" => "account.open", "data" => { "accountId" => "a1", "customerId" => "c1" } }.freeze

  def test_the_runtime_runner_gives_a_failure
    %w[nothing run object_id].each do |name|
      assert_equal "The runtime suite has no operation #{name}", runtime_failure({ name => nil })
    end
    assert_equal "The runner has no clock: give clock: to the runner",
                 runtime_failure({ "time" => "2026-01-01T00:00:00Z" })
    assert_equal 'step 1 (send).status: expected "rejected", got "accepted"',
                 runtime_failure({ "send" => OPEN, "expect" => { "status" => "rejected" } })
    assert_equal "step 2 (stream): expected at least 2, got 1",
                 runtime_failure(RAW, { "stream" => { "name" => "$cat.a-1" }, "expect" => { "count_at_least" => 2 } })
    assert_equal "step 1 (streams): expected 1 items, got 0: []",
                 runtime_failure({ "streams" => { "category" => "account" }, "expect" => [{}] })
    assert_equal "step 1 (repeat 0) (write_raw): expected an object, got nil",
                 runtime_failure({ "repeat" => { "times" => 3, "step" => RAW.merge("expect" => { "n" => 1 }) } })
  end

  def test_the_runtime_runner_matches_what_a_step_expects
    clock = Ledger::Testing::FixedClock.new
    commands = AccountFixture.runtime(Memory.new).command_classes.map(&:type)
    raw = { "write_raw" => { "stream" => "$cat.a-1", "type" => "Raw$n", "data" => { "n" => 1 } } }
    runtime_run(
      { "repeat" => { "times" => 501, "step" => raw } },
      { "stream" => { "name" => "$cat.a-1" }, "expect" => { "count" => 501, "count_at_least" => 501 } },
      { "causation" => { "stream" => "$cat.a-1", "position" => 900 }, "expect" => {} },
      { "contract" => nil, "expect" => { "commands" => commands.sort.reverse } },
      { "send" => { "type" => "none" }, "expect" => { "status" => "error", "error" => "No handler handles the command none" } },
      { "time" => "2026-05-01T00:00:00Z" },
      { "send" => OPEN.merge("interfere" => 1), "expect" => { "status" => "accepted", "attempts" => 2 } },
      clock: clock
    )
    assert_equal Time.utc(2026, 5, 1), clock.now
  end
end
