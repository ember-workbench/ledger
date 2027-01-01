# frozen_string_literal: true

module Rewards
  # A part of a lot: in a hold, a redemption, a transfer or a new lot.
  class Allocation
    include Ledger::Attributes

    attribute :lot_id, :string
    attribute :points, :integer, default: 0
    attribute :expiry_time, :string
  end

  # The points of one earn, with their expiry time.
  class Lot
    include Ledger::Attributes

    attribute :lot_id, :string
    attribute :points, :integer, default: 0
    attribute :remaining, :integer, default: 0
    attribute :expired, :integer, default: 0
    attribute :debt_paid, :integer, default: 0
    attribute :earned_time, :string
    attribute :available_time, :string
    attribute :expiry_time, :string
    attribute :source, :string
    attribute :reversed, :boolean, default: false

    def spendable?(now) = !reversed && remaining.positive? && available_time.to_s <= now && !expired_at?(now)

    def expired_at?(now) = expiry_time.to_s <= now

    def debit_key = [expiry_time.to_s, earned_time.to_s, lot_id.to_s]
  end

  # Points that an order keeps until a capture, a release or the end time.
  class Hold
    include Ledger::Attributes

    attribute :hold_id, :string
    attribute :points, :integer, default: 0
    attribute :end_time, :string
    attribute :allocations, Allocation, array: true, default: -> { [] }

    def ended?(now) = end_time <= now
  end

  # Points that an order used, with the lots that they came from.
  class Redemption
    include Ledger::Attributes

    attribute :redemption_id, :string
    attribute :points, :integer, default: 0
    attribute :allocations, Allocation, array: true, default: -> { [] }
    attribute :refunded, :boolean, default: false
  end

  # The points of a lot in one hold, that a reversal takes.
  class HeldPoints
    include Ledger::Attributes

    attribute :hold_id, :string
    attribute :points, :integer, default: 0
  end
end
