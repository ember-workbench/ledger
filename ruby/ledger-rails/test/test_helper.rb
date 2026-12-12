# frozen_string_literal: true

require "minitest/autorun"
require "ledger"
require "ledger/conformance"
require "ledger/testing"
require_relative "support/account_fixture"

# Makes one minitest method for each case of the YAML suites, for one store adapter.
module ConformanceTests
  def self.slug(name) = name.downcase.gsub(/[^a-z0-9]+/, "_").gsub(/\A_|_\z/, "")

  # Store suite. The block gives [store, store_factory].
  def self.store_suite(test_class, &build)
    Ledger::Conformance.load_cases("store").each do |kase|
      test_class.define_method("test_store_#{slug(kase['name'])}") do
        store, factory = instance_exec(&build)
        runner = Ledger::Conformance::StoreRunner.new(store, store_factory: factory)
        skip "the adapter does not have #{kase['capabilities'].inspect}" unless runner.supported?(kase)

        ConformanceTests.run(self) { runner.run(kase) }
      end
    end
  end

  # Runtime suite. The block gives a store.
  def self.runtime_suite(test_class, &build)
    Ledger::Conformance.load_cases("runtime").each do |kase|
      test_class.define_method("test_runtime_#{slug(kase['name'])}") do
        clock = Ledger::Testing::FixedClock.new("2026-01-01T00:00:00Z")
        runner = Ledger::Conformance::RuntimeRunner.new(
          store: instance_exec(&build),
          runtime: ->(store) { AccountFixture.runtime(store, clock: clock) },
          projection: AccountFixture::Projection,
          clock: clock
        )
        ConformanceTests.run(self) { runner.run(kase) }
      end
    end
  end

  # A step with an unexpected value is a test failure, not an error.
  def self.run(test)
    yield
    test.pass
  rescue Ledger::Conformance::Failure => e
    test.flunk(e.message)
  end
end
