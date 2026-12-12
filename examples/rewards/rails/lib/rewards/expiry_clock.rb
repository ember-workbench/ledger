# frozen_string_literal: true

module Rewards
  # Each 5 minutes: sends points.expire to each account with a lot that has expired or a hold
  # that has ended. The handler decides, so a late run or a second run changes nothing.
  class ExpiryClock < Ledger::Clock
    clock_name :rewards_expiry
    every 300

    def tick(now)
      ExpiringLotsView.due(Rewards.time(now)).each { |id| send_command Expire.new(account_id: id) }
    end
  end
end
