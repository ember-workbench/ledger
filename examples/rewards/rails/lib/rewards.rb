# frozen_string_literal: true

require "time"
require "ledger"

# The rewards registry of the demo (../../domain.md). Plain Ruby on the Ledger core: the Rails
# app of the demo mounts it, and the tests run it on the memory store.
module Rewards
  # The term of a lot that comes back from a refund after its expiry time.
  GRACE_DAYS = 30

  # A time in the form of the data: ISO 8601, UTC, with milliseconds.
  def self.time(value) = Ledger::Message.format_time(value)

  def self.add_days(time, days) = self.time(Time.iso8601(time) + (days * 86_400))

  # The program of an account ID `<member>+<program>`.
  def self.program_of(account_id) = account_id.to_s.split("+", 2)[1].to_s
end

require_relative "rewards/values"
require_relative "rewards/policies"
require_relative "rewards/messages"
require_relative "rewards/account"
require_relative "rewards/transfer"
require_relative "rewards/views"
require_relative "rewards/expiry_clock"
require_relative "rewards/runtime"
