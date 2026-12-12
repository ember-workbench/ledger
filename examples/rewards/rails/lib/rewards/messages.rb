# frozen_string_literal: true

module Rewards
  # The events of an account. Each has the account ID.
  class AccountEvent < Ledger::Event
    attribute :account_id, :string, required: true
  end

  class AccountOpened < AccountEvent
    type "AccountOpened"
    attribute :program, :string
  end

  class PointsEarned < AccountEvent
    type "PointsEarned"
    attribute :reference, :string, required: true
    attribute :points, :integer, required: true
    attribute :debt_paid, :integer, default: 0
    attribute :earned_time, :string
    attribute :available_time, :string
    attribute :expiry_time, :string
    attribute :source, :string
  end

  class PointsRedeemed < AccountEvent
    type "PointsRedeemed"
    attribute :redemption_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :allocations, Allocation, array: true, default: -> { [] }
    attribute :hold_id, :string
  end

  class PointsReserved < AccountEvent
    type "PointsReserved"
    attribute :hold_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :allocations, Allocation, array: true, default: -> { [] }
    attribute :end_time, :string
  end

  class ReservationReleased < AccountEvent
    type "ReservationReleased"
    attribute :hold_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :allocations, Allocation, array: true, default: -> { [] }
  end

  class HoldEnded < AccountEvent
    type "HoldEnded"
    attribute :hold_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :allocations, Allocation, array: true, default: -> { [] }
  end

  class EarnReversed < AccountEvent
    type "EarnReversed"
    attribute :reference, :string, required: true
    attribute :points, :integer, required: true
    attribute :held, HeldPoints, array: true, default: -> { [] }
    attribute :debt, :integer, default: 0

    def held_points = held.sum(&:points)
  end

  class RedemptionRefunded < AccountEvent
    type "RedemptionRefunded"
    attribute :redemption_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :allocations, Allocation, array: true, default: -> { [] }
    attribute :new_lots, Allocation, array: true, default: -> { [] }
    attribute :debt_paid, :integer, default: 0
  end

  class PointsAdjusted < AccountEvent
    type "PointsAdjusted"
    attribute :adjustment_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :reason_code, :string
    attribute :expiry_time, :string
    attribute :allocations, Allocation, array: true, default: -> { [] }
  end

  class PointsExpired < AccountEvent
    type "PointsExpired"
    attribute :lot_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class ExpiryExtended < AccountEvent
    type "ExpiryExtended"
    attribute :lot_id, :string, required: true
    attribute :expiry_time, :string, required: true
  end

  class AccountSuspended < AccountEvent
    type "AccountSuspended"
  end

  class AccountReinstated < AccountEvent
    type "AccountReinstated"
  end

  class AccountClosed < AccountEvent
    type "AccountClosed"
  end

  class PointsForfeited < AccountEvent
    type "PointsForfeited"
    attribute :points, :integer, required: true
  end

  class TransferSent < AccountEvent
    type "TransferSent"
    attribute :transfer_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :allocations, Allocation, array: true, default: -> { [] }
  end

  class TransferReceived < AccountEvent
    type "TransferReceived"
    attribute :transfer_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :lots, Allocation, array: true, default: -> { [] }
  end

  class TransferReturned < AccountEvent
    type "TransferReturned"
    attribute :transfer_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :lots, Allocation, array: true, default: -> { [] }
  end

  # Rejections. Each has a reason.

  class EarnRejected < AccountEvent
    type "EarnRejected"
    attribute :reference, :string
    attribute :reason, :string, required: true
  end

  class RedemptionRejected < AccountEvent
    type "RedemptionRejected"
    attribute :redemption_id, :string
    attribute :reason, :string, required: true
  end

  class ReservationRejected < AccountEvent
    type "ReservationRejected"
    attribute :hold_id, :string
    attribute :reason, :string, required: true
  end

  class CaptureRejected < AccountEvent
    type "CaptureRejected"
    attribute :hold_id, :string
    attribute :reason, :string, required: true
  end

  class ReversalRejected < AccountEvent
    type "ReversalRejected"
    attribute :reference, :string
    attribute :reason, :string, required: true
  end

  class RefundRejected < AccountEvent
    type "RefundRejected"
    attribute :redemption_id, :string
    attribute :reason, :string, required: true
  end

  class AdjustmentRejected < AccountEvent
    type "AdjustmentRejected"
    attribute :adjustment_id, :string
    attribute :reason, :string, required: true
  end

  class TransferDeclined < AccountEvent
    type "TransferDeclined"
    attribute :transfer_id, :string
    attribute :reason, :string, required: true
  end

  class TransferRefused < AccountEvent
    type "TransferRefused"
    attribute :transfer_id, :string
    attribute :reason, :string, required: true
    attribute :lots, Allocation, array: true, default: -> { [] }
  end

  # The events of a transfer.

  class TransferStarted < Ledger::Event
    type "TransferStarted"
    attribute :transfer_id, :string, required: true
    attribute :source_id, :string, required: true
    attribute :target_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class TransferCompleted < Ledger::Event
    type "TransferCompleted"
    attribute :transfer_id, :string, required: true
  end

  class TransferFailed < Ledger::Event
    type "TransferFailed"
    attribute :transfer_id, :string, required: true
    attribute :reason, :string, required: true
  end

  # The commands of an account.
  class AccountCommand < Ledger::Command
    category :points_account
    id_field :account_id
    attribute :account_id, :string, required: true

    # A command that the member of the account or the admin sends.
    def self.for_member
      entity_from :points_account
      allowed(&Policies::MEMBER_OR_ADMIN)
    end

    # A command that only the admin sends.
    def self.for_admin
      entity_from :points_account
      allowed(&Policies::ADMIN_ONLY)
    end

    def self.internal = allowed(&Policies::INTERNAL_ONLY)
  end

  STATUS_REASONS = %i[not_open closed suspended].freeze

  class OpenAccount < AccountCommand
    type "points.open_account"
    for_member
    title "Open a points account"
  end

  class Earn < AccountCommand
    type "points.earn"
    for_member
    title "Earn points"
    mode :async
    reserve :earn_reference, field: :reference, rejection: EarnRejected
    rejects EarnRejected, reasons: %i[not_open closed invalid_points]

    attribute :reference, :string, required: true
    attribute :points, :integer, required: true
    attribute :source, :string, required: true
    attribute :expiry_time, :string, required: true
    attribute :available_time, :string
  end

  class Redeem < AccountCommand
    type "points.redeem"
    for_member
    title "Redeem points"
    rejects RedemptionRejected, reasons: STATUS_REASONS + %i[invalid_points duplicate_redemption insufficient_points]

    attribute :redemption_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class Reserve < AccountCommand
    type "points.reserve"
    for_member
    title "Hold points"
    rejects ReservationRejected, reasons: STATUS_REASONS + %i[invalid_points duplicate_hold insufficient_points]

    attribute :hold_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :end_time, :string, required: true
  end

  class Capture < AccountCommand
    type "points.capture"
    for_member
    title "Capture a hold"
    rejects CaptureRejected, reasons: %i[not_open closed no_hold hold_ended]

    attribute :hold_id, :string, required: true
  end

  class Release < AccountCommand
    type "points.release"
    for_member
    title "Release a hold"

    attribute :hold_id, :string, required: true
  end

  class ReverseEarn < AccountCommand
    type "points.reverse_earn"
    for_admin
    title "Reverse an earn"
    mode :async
    rejects ReversalRejected, reasons: %i[not_open closed no_earn]

    attribute :reference, :string, required: true
  end

  class Refund < AccountCommand
    type "points.refund"
    for_admin
    title "Refund a redemption"
    mode :async
    rejects RefundRejected, reasons: %i[not_open closed no_redemption already_refunded]

    attribute :redemption_id, :string, required: true
  end

  class Adjust < AccountCommand
    type "points.adjust"
    for_admin
    title "Adjust points"
    rejects AdjustmentRejected, reasons: %i[not_open closed invalid_points duplicate_adjustment insufficient_points]

    attribute :adjustment_id, :string, required: true
    attribute :points, :integer, required: true
    attribute :reason_code, :string, required: true
    attribute :expiry_time, :string
  end

  class Expire < AccountCommand
    type "points.expire"
    internal
    mode :async
  end

  class ExtendExpiry < AccountCommand
    type "points.extend_expiry"
    for_admin
    title "Extend the expiry of the lots"
    mode :async

    attribute :expiry_time, :string, required: true
  end

  class SuspendAccount < AccountCommand
    type "points.suspend_account"
    for_admin
    title "Suspend an account"
  end

  class ReinstateAccount < AccountCommand
    type "points.reinstate_account"
    for_admin
    title "Reinstate an account"
  end

  class CloseAccount < AccountCommand
    type "points.close_account"
    for_admin
    title "Close an account"
  end

  class SendTransfer < AccountCommand
    type "points.send_transfer"
    internal
    rejects TransferDeclined, reasons: STATUS_REASONS + %i[insufficient_points]

    attribute :transfer_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class ReceiveTransfer < AccountCommand
    type "points.receive_transfer"
    internal
    rejects TransferRefused, reasons: %i[not_open closed]

    attribute :transfer_id, :string, required: true
    attribute :lots, Allocation, array: true, default: -> { [] }
  end

  class ReturnTransfer < AccountCommand
    type "points.return_transfer"
    internal

    attribute :transfer_id, :string, required: true
    attribute :lots, Allocation, array: true, default: -> { [] }
  end

  # The commands of a transfer.
  class TransferCommand < Ledger::Command
    category :points_transfer
    id_field :transfer_id
    attribute :transfer_id, :string, required: true
  end

  class Transfer < TransferCommand
    type "points.transfer"
    allowed(&Policies::ADMIN_ONLY)
    title "Transfer points"
    mode :async
    rejects TransferFailed, reasons: %i[invalid_points same_account]

    attribute :source_id, :string, required: true
    attribute :target_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class CompleteTransfer < TransferCommand
    type "points.complete_transfer"
    allowed(&Policies::INTERNAL_ONLY)
  end

  class FailTransfer < TransferCommand
    type "points.fail_transfer"
    allowed(&Policies::INTERNAL_ONLY)
    attribute :reason, :string, required: true
  end
end
