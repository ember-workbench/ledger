# frozen_string_literal: true

require "test_helper"

# The scenarios of the demo (../scenarios), on the memory store. Each case starts at
# 2026-01-01T00:00:00Z.
class ScenariosTest < Minitest::Test
  Rewards.scenarios.each do |kase|
    define_method("test_#{kase['name'].downcase.gsub(/[^a-z0-9]+/, '_')}") do
      clock = Ledger::Testing::FixedClock.new("2026-01-01T00:00:00Z")
      runner = Ledger::Conformance::RuntimeRunner.new(
        store: Ledger::Stores::Memory.new,
        runtime: ->(store) { Rewards.runtime(store, clock: clock) },
        projection: Rewards::AccountProjection,
        clock: clock
      )
      runner.run(kase)
    rescue Ledger::Conformance::Failure => e
      flunk(e.message)
    end
  end
end
