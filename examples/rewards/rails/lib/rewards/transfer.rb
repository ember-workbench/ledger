# frozen_string_literal: true

module Rewards
  # A transfer of points from one account to another.
  class PointsTransfer < Ledger::Entity
    attribute :id, :string
    attribute :source_id, :string
    attribute :target_id, :string
    attribute :points, :integer, default: 0
    attribute :status, :string
    attribute :reason, :string

    def started? = status == "started"
  end

  # Applies the events of a transfer to its status.
  class TransferProjection < Ledger::Projection
    entity PointsTransfer

    apply TransferStarted do |started|
      entity.id = started.transfer_id
      entity.source_id = started.source_id
      entity.target_id = started.target_id
      entity.points = started.points
      entity.status = "started"
    end

    apply(TransferCompleted) { |_completed| entity.status = "completed" }

    apply TransferFailed do |failed|
      next unless entity.started?

      entity.status = "failed"
      entity.reason = failed.reason
    end
  end

  # Decides the events that a command of a transfer writes.
  class TransferHandler < Ledger::Handler
    category :points_transfer
    projection TransferProjection

    handle Transfer do |command, transfer|
      next unless transfer.status.nil?

      reason = "invalid_points" unless command.points.positive?
      reason ||= "same_account" if command.source_id == command.target_id
      next reject(TransferFailed, command, reason: reason) if reason

      write TransferStarted.follow(command)
    end

    handle CompleteTransfer do |command, transfer|
      write TransferCompleted.follow(command) if transfer.started?
    end

    handle FailTransfer do |command, transfer|
      write TransferFailed.follow(command) if transfer.started?
    end
  end

  # Moves the points of a transfer: from the source, to the target, and back when the target
  # refuses them.
  class TransferProcess < Ledger::Process
    process_name :rewards_transfer
    reads :points_transfer
    reads :points_account, correlation: :points_transfer

    on TransferStarted do |started|
      send_command SendTransfer.new(account_id: started.source_id, transfer_id: started.transfer_id,
                                    points: started.points)
    end

    on TransferSent do |sent|
      transfer = fetch(:points_transfer, correlation_id)
      send_command ReceiveTransfer.new(account_id: transfer.target_id, transfer_id: transfer.id,
                                       lots: sent.allocations)
    end

    on TransferDeclined do |declined|
      send_command FailTransfer.new(transfer_id: correlation_id, reason: declined.reason)
    end

    on TransferReceived do |_received|
      send_command CompleteTransfer.new(transfer_id: correlation_id)
    end

    on TransferRefused do |refused|
      transfer = fetch(:points_transfer, correlation_id)
      send_command ReturnTransfer.new(account_id: transfer.source_id, transfer_id: transfer.id, lots: refused.lots)
      send_command FailTransfer.new(transfer_id: transfer.id, reason: refused.reason)
    end
  end
end
