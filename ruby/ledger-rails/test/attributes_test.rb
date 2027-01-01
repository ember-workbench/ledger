# frozen_string_literal: true

require "test_helper"

# Attributes, messages and the contract: each type, in the stored form and in the JSON Schema.
class AttributesTest < Minitest::Test
  class Label
    include Ledger::Attributes

    attribute :text, :string
  end

  class Plain
    attr_reader :value

    def initialize(value) = @value = value

    def self.from_data(data) = new(data)
  end

  class Parcel
    include Ledger::Attributes

    attribute :name, :string, required: true
    attribute :weight, :integer
    attribute :ratio, :number
    attribute :fragile, :boolean
    attribute :sent_time, :time
    attribute :due_date, :date
    attribute :extra, :json
    attribute :label, Label
    attribute :plain, Plain
    attribute :size, :string, enum: %i[small large]
    attribute :numbers, :integer, array: true
    attribute :labels, Label, array: true
    attribute :sizes, :string, array: true, enum: %i[a b]
  end

  # A hash that finds its values by symbol too, as HashWithIndifferentAccess does.
  class SymbolHash < Hash
    def [](key) = super(key.to_s)
  end

  class Totals < Ledger::Entity
    attribute :counts, :json, default: -> { Hash.new(0) }
    attribute :lists, :json, default: Hash.new { |hash, key| hash[key] = [] }
    attribute :options, :json, default: { "a" => SymbolHash["b", [1]] }
  end

  TIME = Time.utc(2026, 1, 2, 3, 4, 5)
  STORED = {
    "name" => "n", "weight" => 3, "ratio" => 1.5, "fragile" => false, "sentTime" => "2026-01-02T03:04:05.000000Z",
    "dueDate" => "2026-02-03", "extra" => { "a" => [1] }, "label" => { "text" => "x" }, "plain" => 7,
    "size" => "small", "numbers" => [1, 2], "labels" => [{ "text" => "y" }], "sizes" => ["a"]
  }.freeze

  def test_each_type_has_a_stored_form
    parcel = Parcel.new(name: "n", weight: "3", ratio: 1.5, fragile: false, sent_time: TIME,
                        due_date: Date.new(2026, 2, 3), extra: { "a" => [1] }, label: Label.new(text: "x"), plain: 7,
                        size: "small", numbers: ["1", 2], labels: [Label.new(text: "y")], sizes: ["a"])
    assert_equal STORED, parcel.to_data
    text = Parcel.new(sent_time: "at noon", due_date: "today", label: { "text" => 1 }, labels: [{}])
    assert_equal ["at noon", "today", { "text" => 1 }, [{}], nil],
                 text.to_data.values_at("sentTime", "dueDate", "label", "labels", "numbers")
    assert_raises(ArgumentError) { Parcel.new(weight: "x").to_data }
  end

  # The class of a hash and its default value stay in each copy.
  def test_a_copy_of_a_hash_is_the_same_kind_of_hash
    first = Totals.new
    [first, first.copy].each do |totals|
      totals.counts["x"] += 1
      totals.lists["x"] << 1
      totals.options["a"][:b] << 2
      assert_equal [{ "x" => 1 }, { "x" => [1] }, [1, 2]], [totals.counts, totals.lists, totals.options["a"][:b]]
    end
    assert_equal [{}, {}, [1]], [Totals.new.counts, Totals.new.lists, Totals.new.options["a"][:b]]
  end

  def test_each_type_reads_its_stored_form
    parcel = Parcel.from_data(STORED.merge("weight" => "3", "plain" => { "b" => 1 }, "other" => 1))
    assert_equal [3, 1.5, false, TIME, Date.new(2026, 2, 3)],
                 [parcel.weight, parcel.ratio, parcel.fragile, parcel.sent_time, parcel.due_date]
    assert_equal ["x", ["y"], { "b" => 1 }, [1, 2]],
                 [parcel.label.text, parcel.labels.map(&:text), parcel.plain.value, parcel.numbers]
    label = Label.new(text: "z")
    typed = Parcel.from_data("sentTime" => TIME, "dueDate" => Date.new(2026, 1, 1), "weight" => 4, "label" => label,
                             "numbers" => 5)
    assert_equal [TIME, Date.new(2026, 1, 1), 4, [5]], [typed.sent_time, typed.due_date, typed.weight, typed.numbers]
    assert_same label, typed.label
    assert_nil Parcel.from_data(nil).name
  end

  def test_the_json_schema_of_each_type
    label = { "type" => "object", "properties" => { "text" => { "type" => "string" } }, "required" => [] }
    expected = {
      "name" => { "type" => "string" }, "weight" => { "type" => "integer" }, "ratio" => { "type" => "number" },
      "fragile" => { "type" => "boolean" }, "sentTime" => { "type" => "string", "format" => "date-time" },
      "dueDate" => { "type" => "string", "format" => "date" }, "extra" => {}, "label" => label,
      "plain" => { "type" => "object" }, "size" => { "type" => "string", "enum" => %w[small large] },
      "numbers" => { "type" => "array", "items" => { "type" => "integer" } },
      "labels" => { "type" => "array", "items" => label },
      "sizes" => { "type" => "array", "items" => { "type" => "string", "enum" => %w[a b] } }
    }
    assert_equal({ "type" => "object", "properties" => expected, "required" => ["name"] }, Parcel.json_schema)
  end

  def test_the_contract_fields_of_each_type
    fields = Parcel.contract_fields.to_h { |field| [field["name"], field.except("name")] }
    assert_equal({ "type" => "string", "required" => true }, fields["name"])
    assert_equal({ "type" => "json" }, fields["extra"])
    assert_equal({ "type" => "object", "of" => "Label" }, fields["label"])
    assert_equal({ "type" => "array", "of" => "integer" }, fields["numbers"])
    assert_equal({ "type" => "array", "of" => "Label" }, fields["labels"])
    assert_equal({ "type" => "string", "enum" => %w[small large] }, fields["size"])
    assert_equal(%w[integer number boolean time date],
                 %w[weight ratio fragile sentTime dueDate].map { |name| fields[name]["type"] })
  end

  def test_an_attribute_that_is_not_known
    error = assert_raises(ArgumentError) { Label.new(other: 1) }
    assert_equal "AttributesTest::Label has no attribute other", error.message
    error = assert_raises(Ledger::ConfigurationError) { Class.new(Label) { attribute :a, :text } }
    assert_match(/the type of a is not known: :text/, error.message)
  end

  class Rejected < Ledger::Event
    type "test.rejected"
    attribute :reason, :string
  end

  class Third < Ledger::Event
    type "test.third"
    schema_version 4
    upcast(from: 1) { |data| data.merge("name" => "#{data['name']}1") }
    upcast(from: 3) { |data| data.merge("name" => "#{data['name']}3") }
    attribute :name, :string
  end

  def test_build_runs_the_upcasters_from_the_version_of_the_message
    read = lambda do |version|
      data = { "name" => "a" }
      message = Third.build(Ledger::MessageData.new(type: "test.third", data: data,
                                                    metadata: { "schemaVersion" => version }.compact))
      assert_equal({ "name" => "a" }, data)
      message.name
    end
    assert_equal %w[a13 a3 a3 a a], [nil, 2, 3, 4, 5].map(&read)
    stored = Ledger::MessageData.new(id: "i", type: "test.third", stream_name: "a-1", position: 2, global_position: 3,
                                     time: TIME, data: nil, metadata: nil)
    built = Third.build(stored)
    assert_equal ["i", "a-1", 2, 3, TIME, {}],
                 [built.id, built.stream_name, built.position, built.global_position, built.time, built.metadata]
  end

  def test_the_mode_of_a_command
    command = Class.new(Ledger::Command)
    assert_equal :direct, command.mode
    assert_equal :async, command.mode("async")
    assert_equal :async, command.mode
    error = assert_raises(Ledger::ConfigurationError) { command.mode(:other) }
    assert_equal "The mode is :direct or :async", error.message
    assert_equal :async, command.mode
  end

  class Rename < Ledger::Command
    type "test.rename"
    title "Rename"
    category :test_item
    id_field :item_id
    mode :async
    reserve :item_name, field: :new_name, rejection: Rejected
    attribute :item_id, :string
    attribute :new_name, :string
  end

  class Items < Ledger::Handler
    category :test_item
    projection Class.new(Ledger::Projection) { entity Ledger::Entity }
    handle(Rename) { |_command, _item| nil }
  end

  def test_the_contract_entry_of_a_command
    runtime = Ledger::Runtime.new(message_store: Ledger::Stores::Memory.new, handlers: [Items])
    entry = Ledger::Contract.new(runtime).to_h["commands"].first
    assert_equal ["test.rename", "testItem", "itemId", "async", "Rename"],
                 entry.values_at("type", "category", "idField", "mode", "title")
    assert_equal({ "category" => "itemName", "field" => "newName" }, entry["reservation"])
    assert_equal [{ "event" => "test.rejected", "reasons" => ["duplicate_reference"] }], entry["rejections"]
    refute entry.key?("entityFrom")
    account = Ledger::Contract.new(AccountFixture.runtime(Ledger::Stores::Memory.new)).to_h["commands"].first
    refute account.key?("title")
    refute account.key?("reservation")
  end

  def test_the_cloud_event_has_only_the_keys_with_a_value
    message = Ledger::MessageData.new(id: "i", type: "T", data: {}, metadata: nil)
    assert_equal({ "specversion" => "1.0", "id" => "i", "source" => "s", "type" => "T",
                   "datacontenttype" => "application/json", "data" => {} },
                 Ledger::CloudEvents.from(message, source: "s"))
    message = Ledger::MessageData.new(id: "i", type: "T", stream_name: "a-1", position: 0, global_position: 1,
                                      data: {}, time: TIME,
                                      metadata: { "schemaVersion" => 2, "causationMessageId" => "c",
                                                  "correlationStreamName" => "b-1" })
    assert_equal ["a-1", "2026-01-02T03:04:05.000000Z", "0", "1", "c", "b-1", "2"],
                 Ledger::CloudEvents.from(message, source: "s")
                                    .values_at("subject", "time", "ledgerposition", "ledgerglobalposition",
                                               "ledgercausationid", "ledgercorrelation", "ledgerschemaversion")
  end
end
