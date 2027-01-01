# frozen_string_literal: true

require "test_helper"
require "minitest/mock"
require "tmpdir"
require "ledger/stores/active_record"

# The Active Record store on each database that the environment has. SQLite always runs.
# PostgreSQL runs when LEDGER_DATABASE_URL is set, and MySQL when LEDGER_MYSQL_URL is set.
module ActiveRecordDatabases
  DATABASES = {
    "Sqlite" => { adapter: "sqlite3", database: File.join(Dir.mktmpdir("ledger"), "ledger.sqlite3"),
                  pool: 30, timeout: 10_000 },
    "Postgres" => ENV.fetch("LEDGER_DATABASE_URL", nil) && { url: ENV.fetch("LEDGER_DATABASE_URL", nil), pool: 30 },
    "Mysql" => ENV.fetch("LEDGER_MYSQL_URL", nil) && { url: ENV.fetch("LEDGER_MYSQL_URL", nil), pool: 30 }
  }.compact

  # An abstract base class for each database, and a store with a new table.
  def self.store(name)
    @stores ||= {}
    @stores[name] ||= begin
      base = Class.new(ActiveRecord::Base) { self.abstract_class = true }
      const_set("#{name}Record", base)
      base.establish_connection(DATABASES.fetch(name))
      base.with_connection do |connection|
        Ledger::Stores::ActiveRecord::Schema.drop(connection)
        Ledger::Stores::ActiveRecord::Schema.create(connection)
      end
      Ledger::Stores::ActiveRecord.new(base_class: base)
    end
  end
end

ActiveRecordDatabases::DATABASES.each_key do |name|
  store_test = Class.new(Minitest::Test)
  Object.const_set("#{name}StoreConformanceTest", store_test)
  ConformanceTests.store_suite(store_test) { [ActiveRecordDatabases.store(name), nil] }

  runtime_test = Class.new(Minitest::Test)
  Object.const_set("#{name}RuntimeConformanceTest", runtime_test)
  ConformanceTests.runtime_suite(runtime_test) { ActiveRecordDatabases.store(name) }
end

# MariaDB has no JSON type of its own: Active Record sees the columns data and metadata as text.
class TextColumnTest < Minitest::Test
  def test_the_store_reads_and_writes_json_in_text_columns
    ActiveRecordDatabases.store("Sqlite")
    connection = ActiveRecordDatabases::SqliteRecord.lease_connection
    Ledger::Stores::ActiveRecord::Schema.create(connection, table_name: "text_messages")
    connection.change_column(:text_messages, :data, :text)
    connection.change_column(:text_messages, :metadata, :text)
    store = Ledger::Stores::ActiveRecord.new(base_class: ActiveRecordDatabases::SqliteRecord, table_name: "text_messages")
    message = Ledger::MessageData.new(type: "A", data: { "list" => [1, nil] }, metadata: { "userId" => "u" })
    store.write([message], "a-1")
    assert_equal '{"list":[1,null]}', connection.select_value("SELECT data FROM text_messages")
    assert_equal([message.data, message.metadata], store.last_message("a-1").then { |found| [found.data, found.metadata] })
  end
end

# An app can make its store before it connects to a database.
class StoreBeforeConnectionTest < Minitest::Test
  def test_a_store_needs_no_connection
    base = Class.new(ActiveRecord::Base) { self.abstract_class = true }
    base.stub(:connection_db_config, -> { raise ActiveRecord::ConnectionNotDefined }) do
      assert_equal "early_messages", Ledger::Stores::ActiveRecord.new(base_class: base, table_name: "early_messages").table_name
    end
  end
end

# The tables and the rows of the Active Record store.
class ActiveRecordTableTest < Minitest::Test
  def store = ActiveRecordDatabases.store("Sqlite")

  # The first store makes the class of the database, and the tests run in a random order.
  def connection
    store
    ActiveRecordDatabases::SqliteRecord.lease_connection
  end

  def test_the_schema
    connection.drop_table(:made_messages, if_exists: true)
    connection.drop_table(:made_messages_locks, if_exists: true)
    Ledger::Stores::ActiveRecord::Schema.create(connection, table_name: "made_messages")
    columns = connection.columns(:made_messages).map { |column| [column.name, column.type, column.null, column.limit] }
    assert_equal [
      ["global_position", :integer, false, nil], ["message_id", :string, false, 64],
      ["stream_name", :string, false, nil], ["category", :string, false, nil], ["position", :integer, false, nil],
      ["type", :string, false, nil], ["data", :json, false, nil], ["metadata", :json, false, nil],
      ["time", :datetime, false, nil], ["group_hash", :integer, false, nil], ["correlation", :string, true, nil],
      ["causation_id", :string, true, 64]
    ], columns
    indexes = connection.indexes(:made_messages).to_h { |index| [index.name, [index.columns, index.unique]] }
    assert_equal({ "made_messages_message_id" => [["message_id"], true],
                   "made_messages_stream_position" => [%w[stream_name position], true],
                   "made_messages_category" => [%w[category global_position], false],
                   "made_messages_causation_id" => [["causation_id"], false] }, indexes)
    assert_equal(["category"], connection.columns(:made_messages_locks).map(&:name))
    assert_equal(%w[global_position category], %w[made_messages made_messages_locks].map { |name| connection.primary_key(name) })
  end

  def test_the_row_of_a_message
    store.clear!
    message = Ledger::MessageData.new(id: "i", type: "A", metadata: { "correlationStreamName" => "b-1",
                                                                      "causationMessageId" => "c" })
    message.data = nil
    bare = Ledger::MessageData.new(type: "B")
    bare.metadata = nil
    assert_equal 1, store.write([message, bare], "a-1+x")
    first, second = store.model.order(:position).map(&:attributes)
    assert_equal ["i", "a-1+x", "a", 0, "A", {}, Ledger::StreamName.group_hash("1"), "b", "c"],
                 first.values_at("message_id", "stream_name", "category", "position", "type", "data", "group_hash",
                                 "correlation", "causation_id")
    assert_equal [{}, nil, nil, first["time"]], second.values_at("metadata", "correlation", "causation_id", "time")
    assert_equal(-1, store.write([], "b-1"))
    assert_equal 1, store.write([], "a-1+x", expected_version: 1)
  end

  def test_a_write_that_the_store_refuses
    store.clear!
    id = Array.new(2) { Ledger::MessageData.new(id: "same", type: "A") }
    assert_raises(Ledger::DuplicateMessageIdError) { store.write(id, "a-1") }
    store.write(id.first(1), "a-1")
    error = assert_raises(Ledger::DuplicateMessageIdError) { store.write(id.first(1), "b-1") }
    assert_equal "A message ID is already in the message store", error.message
    error = assert_raises(Ledger::ExpectedVersionError) { store.write([], "a-1", expected_version: 3) }
    assert_equal "The version of a-1 is 0, not 3", error.message
  end

  # Another transaction wrote after the checks: the unique index refuses the rows.
  def test_a_unique_index_that_refuses_a_row
    { "UNIQUE constraint failed: ledger_messages.message_id" => Ledger::DuplicateMessageIdError,
      "UNIQUE constraint failed: ledger_messages.position" => Ledger::ExpectedVersionError }.each do |text, expected|
      refuse = ->(*) { raise ActiveRecord::RecordNotUnique, text }
      store.model.stub(:insert_all!, refuse) do
        assert_raises(expected) { store.write([Ledger::MessageData.new(type: "A")], "z-1") }
      end
    end
  end
end
