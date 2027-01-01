# frozen_string_literal: true

module Rewards
  # The entity of an account: its lots, holds and redemptions.
  class PointsAccount < Ledger::Entity
    snapshot every: 20

    attribute :id, :string
    attribute :program, :string
    attribute :status, :string
    attribute :balance, :integer, default: 0
    attribute :reserved, :integer, default: 0
    attribute :debt, :integer, default: 0
    attribute :lots, Lot, array: true, default: -> { [] }
    attribute :holds, Hold, array: true, default: -> { [] }
    attribute :redemptions, Redemption, array: true, default: -> { [] }
    attribute :adjustments, :string, array: true, default: -> { [] }

    def open? = status == "open"
    def closed? = status == "closed"
    def suspended? = status == "suspended"

    def lot(lot_id) = lots.find { |lot| lot.lot_id == lot_id }
    def hold(hold_id) = holds.find { |hold| hold.hold_id == hold_id }
    def redemption(redemption_id) = redemptions.find { |redemption| redemption.redemption_id == redemption_id }

    # The reason that the status gives for a rejection, or nil.
    def status_reason(suspended: true)
      return "not_open" if status.nil?
      return "closed" if closed?
      return "suspended" if suspended && suspended?

      nil
    end

    # The allocations of `points`, in the debit order, from the lots that `usable` accepts. Nil
    # when the lots have less.
    def allocate(points, &usable)
      needed = points
      allocations = []
      lots.select(&usable).sort_by(&:debit_key).each do |lot|
        break if needed.zero?

        take = [lot.remaining, needed].min
        allocations << Allocation.new(lot_id: lot.lot_id, points: take, expiry_time: lot.expiry_time)
        needed -= take
      end
      needed.zero? ? allocations : nil
    end

    def spendable(points, now) = allocate(points) { |lot| lot.spendable?(now) }

    # The points of a lot in each hold.
    def held_from(lot_id)
      holds.filter_map do |hold|
        points = hold.allocations.select { |allocation| allocation.lot_id == lot_id }.sum(&:points)
        HeldPoints.new(hold_id: hold.hold_id, points: points) if points.positive?
      end
    end

    # Allocations with the current expiry times of their lots.
    def current(allocations)
      allocations.map do |allocation|
        Allocation.new(lot_id: allocation.lot_id, points: allocation.points,
                       expiry_time: lot(allocation.lot_id)&.expiry_time || allocation.expiry_time)
      end
    end
  end

  # Applies the events of an account to its lots, holds and redemptions.
  class AccountProjection < Ledger::Projection
    entity PointsAccount

    apply AccountOpened do |opened|
      entity.id = opened.account_id
      entity.program = opened.program
      entity.status = "open"
    end

    apply PointsEarned do |earned|
      remaining = earned.points - earned.debt_paid
      entity.lots << Lot.new(lot_id: earned.reference, points: earned.points, remaining: remaining,
                             debt_paid: earned.debt_paid, earned_time: earned.earned_time,
                             available_time: earned.available_time, expiry_time: earned.expiry_time,
                             source: earned.source)
      entity.debt -= earned.debt_paid
      entity.balance += remaining
    end

    apply PointsRedeemed do |redeemed|
      if redeemed.hold_id
        entity.holds.reject! { |hold| hold.hold_id == redeemed.hold_id }
        entity.reserved -= redeemed.points
      else
        take(redeemed.allocations)
      end
      entity.balance -= redeemed.points
      entity.redemptions << Redemption.new(redemption_id: redeemed.redemption_id, points: redeemed.points,
                                           allocations: redeemed.allocations)
    end

    apply PointsReserved do |reserved|
      take(reserved.allocations)
      entity.holds << Hold.new(hold_id: reserved.hold_id, points: reserved.points, end_time: reserved.end_time,
                               allocations: reserved.allocations)
      entity.reserved += reserved.points
    end

    apply ReservationReleased do |released|
      end_hold(released.hold_id, released.allocations, released.points)
    end

    apply HoldEnded do |ended|
      end_hold(ended.hold_id, ended.allocations, ended.points)
    end

    apply EarnReversed do |reversed|
      lot = entity.lot(reversed.reference)
      lot.remaining -= reversed.points
      lot.reversed = true
      reversed.held.each do |held|
        hold = entity.hold(held.hold_id)
        hold.points -= held.points
        hold.allocations.reject! { |allocation| allocation.lot_id == lot.lot_id }
      end
      entity.reserved -= reversed.held_points
      entity.balance -= reversed.points + reversed.held_points
      entity.debt += reversed.debt
    end

    apply RedemptionRefunded do |refunded|
      give(refunded.allocations)
      refunded.new_lots.each { |lot| add_lot(lot, "refund", refunded) }
      entity.redemption(refunded.redemption_id).refunded = true
      entity.debt -= refunded.debt_paid
      entity.balance += refunded.points - refunded.debt_paid
    end

    apply PointsAdjusted do |adjusted|
      if adjusted.points.positive?
        add_lot(Allocation.new(lot_id: adjusted.adjustment_id, points: adjusted.points,
                               expiry_time: adjusted.expiry_time), "adjustment", adjusted)
      else
        take(adjusted.allocations)
      end
      entity.adjustments << adjusted.adjustment_id
      entity.balance += adjusted.points
    end

    apply PointsExpired do |expired|
      lot = entity.lot(expired.lot_id)
      lot.remaining -= expired.points
      lot.expired += expired.points
      entity.balance -= expired.points
    end

    apply ExpiryExtended do |extended|
      entity.lot(extended.lot_id).expiry_time = extended.expiry_time
      entity.holds.each do |hold|
        hold.allocations.each do |allocation|
          allocation.expiry_time = extended.expiry_time if allocation.lot_id == extended.lot_id
        end
      end
    end

    apply(AccountSuspended) { |_event| entity.status = "suspended" }
    apply(AccountReinstated) { |_event| entity.status = "open" }
    apply(AccountClosed) { |_event| entity.status = "closed" }

    apply PointsForfeited do |forfeited|
      entity.lots.each { |lot| lot.remaining = 0 }
      entity.holds = []
      entity.reserved = 0
      entity.balance -= forfeited.points
    end

    apply TransferSent do |sent|
      take(sent.allocations)
      entity.balance -= sent.points
    end

    apply TransferReceived do |received|
      received.lots.each { |lot| add_lot(lot, "transfer", received) }
      entity.balance += received.points
    end

    apply TransferReturned do |returned|
      returned.lots.each { |lot| add_lot(lot, "transfer", returned) }
      entity.balance += returned.points
    end

    def take(allocations)
      allocations.each { |allocation| entity.lot(allocation.lot_id).remaining -= allocation.points }
    end

    def give(allocations)
      allocations.each { |allocation| entity.lot(allocation.lot_id).remaining += allocation.points }
    end

    def end_hold(hold_id, allocations, points)
      give(allocations)
      entity.holds.reject! { |hold| hold.hold_id == hold_id }
      entity.reserved -= points
    end

    def add_lot(allocation, source, event)
      time = event.metadata["commandTime"]
      entity.lots << Lot.new(lot_id: allocation.lot_id, points: allocation.points, remaining: allocation.points,
                             earned_time: time, available_time: time, expiry_time: allocation.expiry_time,
                             source: source)
    end
  end

  # Decides the events that a command of an account writes.
  class AccountHandler < Ledger::Handler # rubocop:disable Metrics/ClassLength -- the same class in each language
    category :points_account
    projection AccountProjection

    handle OpenAccount do |command, account|
      write AccountOpened.follow(command, program: Rewards.program_of(command.account_id)) if account.status.nil?
    end

    handle Earn do |command, account|
      reason = account.status_reason(suspended: false)
      reason ||= "invalid_points" unless command.points.positive?
      next reject(EarnRejected, command, reason: reason) if reason

      write PointsEarned.follow(command, debt_paid: [command.points, account.debt].min, earned_time: now,
                                         available_time: Rewards.time(command.available_time || now),
                                         expiry_time: Rewards.time(command.expiry_time))
    end

    handle Redeem do |command, account|
      reason = account.status_reason
      reason ||= "invalid_points" unless command.points.positive?
      reason ||= "duplicate_redemption" if account.redemption(command.redemption_id)
      allocations = account.spendable(command.points, now) unless reason
      reason ||= "insufficient_points" unless allocations
      next reject(RedemptionRejected, command, reason: reason) if reason

      write PointsRedeemed.follow(command, allocations: allocations)
    end

    handle Reserve do |command, account|
      reason = account.status_reason
      reason ||= "invalid_points" unless command.points.positive?
      reason ||= "duplicate_hold" if account.hold(command.hold_id) || account.redemption(command.hold_id)
      allocations = account.spendable(command.points, now) unless reason
      reason ||= "insufficient_points" unless allocations
      next reject(ReservationRejected, command, reason: reason) if reason

      write PointsReserved.follow(command, allocations: allocations, end_time: Rewards.time(command.end_time))
    end

    handle Capture do |command, account|
      hold = account.hold(command.hold_id)
      reason = account.status_reason(suspended: false)
      reason ||= "no_hold" unless hold
      reason ||= "hold_ended" if hold&.ended?(now)
      next reject(CaptureRejected, command, reason: reason) if reason

      write PointsRedeemed.follow(command, redemption_id: hold.hold_id, points: hold.points,
                                           allocations: account.current(hold.allocations))
    end

    handle Release do |command, account|
      hold = account.hold(command.hold_id)
      next unless hold

      write ReservationReleased.follow(command, points: hold.points, allocations: account.current(hold.allocations))
    end

    handle ReverseEarn do |command, account|
      lot = account.lot(command.reference)
      reason = account.status_reason(suspended: false)
      reason ||= "no_earn" if lot.nil? || lot.reversed
      next reject(ReversalRejected, command, reason: reason) if reason

      held = account.held_from(lot.lot_id)
      debt = lot.points - lot.remaining - held.sum(&:points) - lot.expired
      write EarnReversed.follow(command, points: lot.remaining, held: held, debt: debt)
    end

    handle Refund do |command, account|
      redemption = account.redemption(command.redemption_id)
      reason = account.status_reason(suspended: false)
      reason ||= "no_redemption" unless redemption
      reason ||= "already_refunded" if redemption&.refunded
      next reject(RefundRejected, command, reason: reason) if reason

      write refund(account, redemption)
    end

    handle Adjust do |command, account|
      reason = account.status_reason(suspended: false)
      reason ||= "invalid_points" if command.points.zero? || (command.points.positive? && command.expiry_time.nil?)
      reason ||= "duplicate_adjustment" if account.adjustments.include?(command.adjustment_id) ||
                                           account.lot(command.adjustment_id)
      if reason.nil? && command.points.negative?
        allocations = account.allocate(-command.points) do |lot|
          !lot.reversed && lot.remaining.positive? && !lot.expired_at?(now)
        end
        reason = "insufficient_points" unless allocations
      end
      next reject(AdjustmentRejected, command, reason: reason) if reason

      expiry_time = command.points.positive? ? Rewards.time(command.expiry_time) : nil
      write PointsAdjusted.follow(command, expiry_time: expiry_time, allocations: allocations || [])
    end

    handle Expire do |command, account|
      next if account.status.nil? || account.closed?

      returned = Hash.new(0)
      account.holds.select { |hold| hold.ended?(now) }.each do |hold|
        hold.allocations.each { |allocation| returned[allocation.lot_id] += allocation.points }
        write HoldEnded.follow(command, hold_id: hold.hold_id, points: hold.points,
                                        allocations: account.current(hold.allocations))
      end
      account.lots.each do |lot|
        points = lot.remaining + returned[lot.lot_id]
        next if lot.reversed || points.zero? || !lot.expired_at?(now)

        write PointsExpired.follow(command, lot_id: lot.lot_id, points: points)
      end
    end

    handle ExtendExpiry do |command, account|
      expiry_time = Rewards.time(command.expiry_time)
      account.lots.each do |lot|
        has_points = lot.remaining.positive? || account.held_from(lot.lot_id).any?
        next if lot.reversed || !has_points || lot.expired_at?(now) || lot.expiry_time >= expiry_time

        write ExpiryExtended.follow(command, lot_id: lot.lot_id, expiry_time: expiry_time)
      end
    end

    handle SuspendAccount do |command, account|
      write AccountSuspended.follow(command) if account.open?
    end

    handle ReinstateAccount do |command, account|
      write AccountReinstated.follow(command) if account.suspended?
    end

    handle CloseAccount do |command, account|
      next unless account.open? || account.suspended?

      write AccountClosed.follow(command)
      write PointsForfeited.follow(command, points: account.balance) if account.balance.positive?
    end

    handle SendTransfer do |command, account|
      reason = account.status_reason
      allocations = account.spendable(command.points, now) unless reason
      reason ||= "insufficient_points" unless allocations
      next reject(TransferDeclined, command, reason: reason) if reason

      write TransferSent.follow(command, allocations: allocations)
    end

    handle ReceiveTransfer do |command, account|
      reason = account.status_reason(suspended: false)
      next reject(TransferRefused, command, reason: reason) if reason

      lots = command.lots.map do |lot|
        Allocation.new(lot_id: "#{command.transfer_id}/#{lot.lot_id}", points: lot.points, expiry_time: lot.expiry_time)
      end
      write TransferReceived.follow(command, points: lots.sum(&:points), lots: lots)
    end

    handle ReturnTransfer do |command, account|
      lots = command.lots.map do |lot|
        Allocation.new(lot_id: "#{command.transfer_id}/return/#{lot.lot_id}", points: lot.points,
                       expiry_time: lot.expiry_time)
      end
      points = lots.sum(&:points)
      write TransferReturned.follow(command, points: points, lots: lots)
      write PointsForfeited.follow(command, points: points) if account.closed? && points.positive?
    end

    # The time of the command, in the form of the data.
    def now = @now ||= Rewards.time(time)

    # The points of a live lot go back to it. The points of another lot pay the debt of a reversed
    # earn first, and the rest becomes a new lot.
    def refund(account, redemption)
      debt = account.debt
      gone, live = redemption.allocations.partition { |allocation| gone?(account.lot(allocation.lot_id)) }
      new_lots = gone.filter_map do |allocation|
        pay = account.lot(allocation.lot_id).reversed ? [allocation.points, debt].min : 0
        debt -= pay
        grace_lot(allocation, allocation.points - pay, redemption) if allocation.points > pay
      end
      RedemptionRefunded.follow(command, points: redemption.points, allocations: account.current(live),
                                         new_lots: new_lots, debt_paid: account.debt - debt)
    end

    def gone?(lot) = lot.reversed || lot.expired_at?(now)

    def grace_lot(allocation, points, redemption)
      Allocation.new(lot_id: "#{allocation.lot_id}/refund/#{redemption.redemption_id}", points: points,
                     expiry_time: Rewards.add_days(now, GRACE_DAYS))
    end
  end
end
