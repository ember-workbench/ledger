# frozen_string_literal: true

# The presenter, the runtime and the scenarios of the rewards registry.
module Rewards
  VIEWS = [BalancesView, StatementView, ExpiringLotsView, LiabilityView].freeze

  # What the wallet shows: the points at the time `at`, and the lots that expire first.
  def self.presenter(allowed: nil)
    fields = { status: :string, balance: :integer, available: :integer, pending: :integer, reserved: :integer,
               debt: :integer, lots: :json }
    Ledger::Presenter.new(:points_account, category: :points_account, fields: fields, allowed: allowed) do |account, at|
      now = Rewards.time(at)
      live = account.lots.select { |lot| lot.remaining.positive? && !lot.reversed && !lot.expired_at?(now) }
      { status: account.status, balance: account.balance,
        available: live.select { |lot| lot.spendable?(now) }.sum(&:remaining),
        pending: live.reject { |lot| lot.spendable?(now) }.sum(&:remaining),
        reserved: account.reserved, debt: account.debt,
        lots: live.sort_by(&:debit_key).map do |lot|
          { "lotId" => lot.lot_id, "points" => lot.remaining, "availableTime" => lot.available_time,
            "expiryTime" => lot.expiry_time }
        end }
    end
  end

  # A runtime of the rewards registry, with empty views.
  def self.runtime(message_store, allowed: nil, **)
    VIEWS.each(&:clear)
    Ledger::Runtime.new(message_store: message_store, handlers: [AccountHandler, TransferHandler],
                        presenters: [presenter(allowed: allowed)], views: VIEWS, processes: [TransferProcess],
                        clocks: [ExpiryClock], **)
  end

  # The scenarios of the demo (../../scenarios).
  def self.scenarios
    Dir[File.expand_path("../../../scenarios/*.yaml", __dir__)].flat_map do |file|
      YAML.load_file(file).fetch("cases")
    end
  end
end
