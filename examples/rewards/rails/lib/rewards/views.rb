# frozen_string_literal: true

module Rewards
  # Rows in memory, for the views of the demo. The demo rebuilds the views at start.
  class Rows
    def initialize
      @rows = {}
      @lock = Mutex.new
    end

    def clear = @lock.synchronize { @rows.clear }

    def get(key) = @lock.synchronize { deep_copy(@rows[key]) }

    def all = @lock.synchronize { deep_copy(@rows) }

    # Changes the row of `key` with the event, unless the row has the event already.
    def change(key, event, start:)
      @lock.synchronize do
        row = @rows[key] ||= deep_copy(start).merge("version" => -1)
        next if row["version"] >= event.position

        yield row
        row["version"] = event.position
      end
    end

    # Changes the row of `key`, with no check of the position.
    def update(key, start:)
      @lock.synchronize { yield(@rows[key] ||= deep_copy(start)) }
    end

    private

    def deep_copy(value) = value.nil? ? nil : Marshal.load(Marshal.dump(value))
  end

  # How an event changes the balance, the reserved points and the debt of an account.
  module Changes
    def self.of(event)
      case event
      when PointsEarned, RedemptionRefunded then [event.points - event.debt_paid, 0, -event.debt_paid]
      when PointsRedeemed then [-event.points, event.hold_id ? -event.points : 0, 0]
      when PointsReserved then [0, event.points, 0]
      when ReservationReleased, HoldEnded then [0, -event.points, 0]
      when EarnReversed then [-(event.points + event.held_points), -event.held_points, event.debt]
      when PointsAdjusted, TransferReceived, TransferReturned then [event.points, 0, 0]
      when PointsExpired, PointsForfeited, TransferSent then [-event.points, 0, 0]
      else [0, 0, 0]
      end
    end

    # The statement kind of an event, and the field of its reference.
    KINDS = {
      PointsEarned => ["earned", :reference], PointsRedeemed => ["redeemed", :redemption_id],
      PointsReserved => ["reserved", :hold_id], ReservationReleased => ["released", :hold_id],
      HoldEnded => ["hold_ended", :hold_id], EarnReversed => ["reversed", :reference],
      RedemptionRefunded => ["refunded", :redemption_id], PointsAdjusted => ["adjusted", :adjustment_id],
      PointsExpired => ["expired", :lot_id], PointsForfeited => ["forfeited", nil],
      TransferSent => ["transfer_sent", :transfer_id], TransferReceived => ["transfer_received", :transfer_id],
      TransferReturned => ["transfer_returned", :transfer_id]
    }.freeze

    def self.time(event) = event.metadata["commandTime"]
  end

  # One row for each account: status, balance, reserved, debt.
  class BalancesView < Ledger::View
    view_name :rewards_balances
    reads :points_account
    mode :inline

    ROWS = Rows.new
    START = { "status" => nil, "program" => nil, "balance" => 0, "reserved" => 0, "debt" => 0 }.freeze

    def self.clear = ROWS.clear
    def self.read(id) = (row = ROWS.get(id)) ? row.merge("exists" => true) : { "exists" => false }
    def self.all = ROWS.all.sort.map { |id, row| row.merge("accountId" => id) }

    apply AccountOpened do |opened|
      ROWS.change(opened.account_id, opened, start: START) do |row|
        row["status"] = "open"
        row["program"] = opened.program
      end
    end

    { AccountSuspended => "suspended", AccountReinstated => "open", AccountClosed => "closed" }.each do |klass, status|
      apply(klass) { |event| ROWS.change(event.account_id, event, start: START) { |row| row["status"] = status } }
    end

    Changes::KINDS.each_key do |klass|
      apply klass do |event|
        ROWS.change(event.account_id, event, start: START) do |row|
          balance, reserved, debt = Changes.of(event)
          row["balance"] += balance
          row["reserved"] = event.is_a?(PointsForfeited) ? 0 : row["reserved"] + reserved
          row["debt"] += debt
        end
      end
    end
  end

  # One row for each event that changes the balance or the holds of an account.
  class StatementView < Ledger::View
    view_name :rewards_statement
    reads :points_account

    ROWS = Rows.new
    START = { "balance" => 0, "rows" => [] }.freeze

    def self.clear = ROWS.clear
    def self.read(id) = (row = ROWS.get(id)) ? { "exists" => true, "rows" => row["rows"] } : { "exists" => false }

    Changes::KINDS.each do |klass, (kind, field)|
      apply klass do |event|
        ROWS.change(event.account_id, event, start: START) do |row|
          points, = Changes.of(event)
          row["balance"] += points
          row["rows"] << { "position" => event.position, "time" => Changes.time(event), "kind" => kind,
                           "points" => points, "reference" => field && event.public_send(field),
                           "balance" => row["balance"] }
        end
      end
    end
  end

  # One row for each lot with points left, and one for each hold. The expiry clock reads it.
  class ExpiringLotsView < Ledger::View
    view_name :rewards_expiring_lots
    reads :points_account
    mode :inline

    ROWS = Rows.new
    START = { "lots" => {}, "holds" => {} }.freeze

    def self.clear = ROWS.clear

    def self.read(id)
      row = ROWS.get(id)
      return { "exists" => false } unless row

      lots = row["lots"].map { |lot_id, lot| { "lotId" => lot_id }.merge(lot) }
      holds = row["holds"].map { |hold_id, hold| { "holdId" => hold_id }.merge(hold) }
      { "exists" => true, "lots" => lots.sort_by { |lot| [lot["expiryTime"], lot["lotId"]] },
        "holds" => holds.sort_by { |hold| [hold["endTime"], hold["holdId"]] } }
    end

    # The accounts with a lot that has expired or a hold that has ended at the time `now`.
    def self.due(now)
      ROWS.all.select do |_id, row|
        row["lots"].values.any? { |lot| lot["expiryTime"] <= now } ||
          row["holds"].values.any? { |hold| hold["endTime"] <= now }
      end.keys.sort
    end

    def self.add(row, allocations)
      allocations.each do |allocation|
        lot = row["lots"][allocation.lot_id] ||= { "points" => 0, "expiryTime" => allocation.expiry_time }
        lot["points"] += allocation.points
        row["lots"].delete(allocation.lot_id) unless lot["points"].positive?
      end
    end

    def self.take(row, allocations)
      add(row, allocations.map { |allocation| Allocation.new(lot_id: allocation.lot_id, points: -allocation.points) })
    end

    def self.change(event, &) = ROWS.change(event.account_id, event, start: START, &)

    apply PointsEarned do |earned|
      change(earned) do |row|
        self.class.add(row, [Allocation.new(lot_id: earned.reference, points: earned.points - earned.debt_paid,
                                            expiry_time: earned.expiry_time)])
      end
    end

    apply PointsRedeemed do |redeemed|
      change(redeemed) do |row|
        redeemed.hold_id ? row["holds"].delete(redeemed.hold_id) : self.class.take(row, redeemed.allocations)
      end
    end

    apply PointsReserved do |reserved|
      change(reserved) do |row|
        self.class.take(row, reserved.allocations)
        row["holds"][reserved.hold_id] = { "points" => reserved.points, "endTime" => reserved.end_time }
      end
    end

    [ReservationReleased, HoldEnded].each do |klass|
      apply klass do |event|
        change(event) do |row|
          row["holds"].delete(event.hold_id)
          self.class.add(row, event.allocations)
        end
      end
    end

    apply EarnReversed do |reversed|
      change(reversed) do |row|
        row["lots"].delete(reversed.reference)
        reversed.held.each { |held| row["holds"][held.hold_id]["points"] -= held.points if row["holds"][held.hold_id] }
      end
    end

    apply RedemptionRefunded do |refunded|
      change(refunded) { |row| self.class.add(row, refunded.allocations + refunded.new_lots) }
    end

    apply PointsAdjusted do |adjusted|
      change(adjusted) do |row|
        if adjusted.points.positive?
          self.class.add(row, [Allocation.new(lot_id: adjusted.adjustment_id, points: adjusted.points,
                                              expiry_time: adjusted.expiry_time)])
        else
          self.class.take(row, adjusted.allocations)
        end
      end
    end

    apply PointsExpired do |expired|
      change(expired) { |row| self.class.take(row, [Allocation.new(lot_id: expired.lot_id, points: expired.points)]) }
    end

    apply ExpiryExtended do |extended|
      change(extended) { |row| row["lots"][extended.lot_id]&.store("expiryTime", extended.expiry_time) }
    end

    apply PointsForfeited do |forfeited|
      change(forfeited) do |row|
        row["lots"].clear
        row["holds"].clear
      end
    end

    apply TransferSent do |sent|
      change(sent) { |row| self.class.take(row, sent.allocations) }
    end

    [TransferReceived, TransferReturned].each do |klass|
      apply(klass) { |event| change(event) { |row| self.class.add(row, event.lots) } }
    end

    private

    def change(event, &) = self.class.change(event, &)
  end

  # One row for each program and month.
  class LiabilityView < Ledger::View
    view_name :rewards_liability
    reads :points_account

    ROWS = Rows.new
    SEEN = Rows.new
    START = { "earned" => 0, "redeemed" => 0, "expired" => 0, "net" => 0 }.freeze

    def self.clear
      ROWS.clear
      SEEN.clear
    end

    def self.read(program)
      months = ROWS.all.select { |key, _row| key.start_with?("#{program}|") }.sort
      return { "exists" => false } if months.empty?

      outstanding = 0
      rows = months.map do |key, row|
        outstanding += row["net"]
        { "month" => key.split("|", 2)[1], "earned" => row["earned"], "redeemed" => row["redeemed"],
          "expired" => row["expired"], "outstanding" => outstanding }
      end
      { "exists" => true, "months" => rows }
    end

    Changes::KINDS.each_key do |klass|
      apply klass do |event|
        SEEN.change(event.account_id, event, start: {}) do
          key = "#{Rewards.program_of(event.account_id)}|#{Changes.time(event).to_s[0, 7]}"
          ROWS.update(key, start: START) { |row| self.class.count(row, event) }
        end
      end
    end

    def self.count(row, event)
      row["net"] += Changes.of(event).first
      case event
      when PointsEarned then row["earned"] += event.points
      when PointsAdjusted then row["earned"] += event.points if event.points.positive?
      when PointsRedeemed then row["redeemed"] += event.points
      when RedemptionRefunded then row["redeemed"] -= event.points
      when PointsExpired, PointsForfeited then row["expired"] += event.points
      end
    end
  end
end
