# frozen_string_literal: true

require "test_helper"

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
    assert_equal [%w[a], %w[a b]], boards.replay("1").map { |_message, entity| entity.marks.keys }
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
    assert_equal ["a", { "list" => [] }, ""], Parcel.new.then { |parcel| [parcel.label.text, parcel.tags, parcel.note] }
  end

  def test_a_message_from_the_memory_store_is_a_copy
    store = Ledger::Stores::Memory.new
    store.write([Ledger::MessageData.new(id: "m1", type: "A", data: { "list" => [] }, metadata: { "causationMessageId" => "c" })], "a-1")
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

  def test_a_command_with_no_entity_id_is_not_sent
    store = Ledger::Stores::Memory.new
    runtime = AccountFixture.runtime(store)
    [{ "customerId" => "c1" }, { "accountId" => "", "customerId" => "c1" }].each do |data|
      error = assert_raises(Ledger::ConfigurationError) { runtime.send_command("account.open", data: data) }
      assert_match(/has no account_id\z/, error.message)
    end
    assert_empty store.read_category("account:command")
  end
end
