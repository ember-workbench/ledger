# frozen_string_literal: true

require "test_helper"

class MemoryStoreConformanceTest < Minitest::Test
  STORE = Ledger::Stores::Memory.new
  ConformanceTests.store_suite(self) { [STORE, nil] }
end

class MemoryRuntimeConformanceTest < Minitest::Test
  ConformanceTests.runtime_suite(self) { Ledger::Stores::Memory.new }
end
