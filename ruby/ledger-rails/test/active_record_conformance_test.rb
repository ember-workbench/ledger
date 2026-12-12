# frozen_string_literal: true

require "test_helper"
require "tmpdir"
require "ledger/stores/active_record"

# The Active Record store on each database that the environment has. SQLite always runs.
# PostgreSQL runs when LEDGER_DATABASE_URL is set, and MySQL when LEDGER_MYSQL_URL is set.
module ActiveRecordDatabases
  DATABASES = {
    "Sqlite" => { adapter: "sqlite3", database: File.join(Dir.mktmpdir("ledger"), "ledger.sqlite3"),
                  pool: 30, timeout: 10_000 },
    "Postgres" => ENV["LEDGER_DATABASE_URL"] && { url: ENV["LEDGER_DATABASE_URL"], pool: 30 },
    "Mysql" => ENV["LEDGER_MYSQL_URL"] && { url: ENV["LEDGER_MYSQL_URL"], pool: 30 }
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
