# frozen_string_literal: true

require "test_helper"

# Random sequences of commands on one account. After each command:
#
# - the rule of the totals holds (../domain.md), and the balance is not less than zero,
# - the balance is the sum of the lots and the holds,
# - the entity from the snapshots equals the entity from the full stream,
# - the views agree with the entity.
#
# LEDGER_PROPERTY_RUNS=<n> sets the count of sequences (25 by default).
# LEDGER_PROPERTY_SEED=<n> runs one sequence again.
class PropertyTest < Minitest::Test
  ACCOUNT = "m1+gold"
  DAY = 86_400

  IN = lambda do |event|
    case event
    when Rewards::PointsEarned, Rewards::RedemptionRefunded, Rewards::TransferReceived, Rewards::TransferReturned
      event.points
    when Rewards::PointsAdjusted then [event.points, 0].max
    else 0
    end
  end

  OUT = lambda do |event|
    case event
    when Rewards::PointsEarned, Rewards::RedemptionRefunded then event.debt_paid
    when Rewards::PointsRedeemed, Rewards::PointsExpired, Rewards::PointsForfeited, Rewards::TransferSent
      event.points
    when Rewards::EarnReversed then event.points + event.held_points
    when Rewards::PointsAdjusted then [-event.points, 0].max
    else 0
    end
  end

  def seeds
    return [Integer(ENV["LEDGER_PROPERTY_SEED"])] if ENV["LEDGER_PROPERTY_SEED"]

    (1..Integer(ENV.fetch("LEDGER_PROPERTY_RUNS", "25"))).to_a
  end

  def test_the_totals_hold_after_each_command
    seeds.each { |seed| run_sequence(seed) }
  end

  private

  def run_sequence(seed)
    random = Random.new(seed)
    clock = Ledger::Testing::FixedClock.new("2026-01-01T00:00:00Z")
    store = Ledger::Stores::Memory.new
    runtime = Rewards.runtime(store, clock: clock)
    host = Ledger::Host.new(runtime)
    ids = Hash.new { |hash, key| hash[key] = [] }
    runtime.send_command(Rewards::OpenAccount.new(account_id: ACCOUNT))

    60.times do |step|
      clock.advance(random.rand < 0.9 ? random.rand(0..(3 * 3600)) : random.rand(0..(10 * DAY)))
      command = next_command(random, step, clock.now, ids)
      result = runtime.send_command(command, mode: :direct)
      remember(ids, command, result)
      settle(host)
      check(store, runtime, "seed #{seed}, step #{step}, #{command.type} #{command.to_data}")
    end
  end

  def next_command(random, step, now, ids)
    at = ->(seconds) { Rewards.time(now + seconds) }
    pick = ->(kind) { ids[kind].empty? || random.rand < 0.1 ? "x#{step}" : ids[kind].last(3).sample(random: random) }
    case random.rand(100)
    when 0...25
      reference = "o#{step}"
      available = random.rand < 0.3 ? at.call(random.rand(1..5) * DAY) : nil
      Rewards::Earn.new(account_id: ACCOUNT, reference: reference, points: random.rand(1..100), source: "purchase",
                        expiry_time: at.call(random.rand(1..60) * DAY), available_time: available)
    when 25...40
      Rewards::Redeem.new(account_id: ACCOUNT, redemption_id: "r#{step}", points: random.rand(1..120))
    when 40...50
      Rewards::Reserve.new(account_id: ACCOUNT, hold_id: "h#{step}", points: random.rand(1..80),
                           end_time: at.call(random.rand(1..72) * 3600))
    when 50...55 then Rewards::Capture.new(account_id: ACCOUNT, hold_id: pick.call(:hold))
    when 55...60 then Rewards::Release.new(account_id: ACCOUNT, hold_id: pick.call(:hold))
    when 60...66 then Rewards::ReverseEarn.new(account_id: ACCOUNT, reference: pick.call(:earn))
    when 66...72 then Rewards::Refund.new(account_id: ACCOUNT, redemption_id: pick.call(:redemption))
    when 72...80
      points = random.rand < 0.5 ? random.rand(1..50) : -random.rand(1..80)
      Rewards::Adjust.new(account_id: ACCOUNT, adjustment_id: "j#{step}", points: points, reason_code: "test",
                          expiry_time: points.positive? ? at.call(random.rand(1..60) * DAY) : nil)
    when 80...90 then Rewards::Expire.new(account_id: ACCOUNT)
    when 90...95 then Rewards::ExtendExpiry.new(account_id: ACCOUNT, expiry_time: at.call(random.rand(1..90) * DAY))
    when 95...97 then Rewards::SuspendAccount.new(account_id: ACCOUNT)
    when 97...99 then Rewards::ReinstateAccount.new(account_id: ACCOUNT)
    else random.rand < 0.3 ? Rewards::CloseAccount.new(account_id: ACCOUNT) : Rewards::Expire.new(account_id: ACCOUNT)
    end
  end

  def remember(ids, command, result)
    return unless result.status == :accepted && result.events.any?

    case command
    when Rewards::Earn then ids[:earn] << command.reference
    when Rewards::Reserve then ids[:hold] << command.hold_id
    when Rewards::Redeem then ids[:redemption] << command.redemption_id
    when Rewards::Capture
      ids[:redemption] << command.hold_id
      ids[:hold].delete(command.hold_id)
    when Rewards::Release then ids[:hold].delete(command.hold_id)
    end
  end

  def settle(host)
    20.times { break if host.consume.values.sum.zero? }
  end

  def check(store, runtime, label)
    events = store.read_stream("pointsAccount-#{ACCOUNT}").filter_map do |message|
      Ledger.registry.find(message.type)&.build(message)
    end
    account_store = runtime.store_for("pointsAccount")
    account, = account_store.fetch(ACCOUNT, use_cache: false)
    full, = account_store.fetch(ACCOUNT, use_cache: false, snapshots: false)

    assert_equal events.sum(&IN) - events.sum(&OUT), account.balance, "#{label}: the totals"
    assert_operator account.balance, :>=, 0, label
    assert_operator account.debt, :>=, 0, label
    assert account.lots.all? { |lot| lot.remaining >= 0 }, "#{label}: a lot is less than zero"
    assert_equal account.lots.sum(&:remaining) + account.reserved, account.balance, "#{label}: the lots"
    assert_equal account.holds.sum(&:points), account.reserved, "#{label}: the holds"
    account.holds.each { |hold| assert_equal hold.allocations.sum(&:points), hold.points, "#{label}: a hold" }
    assert_equal full.to_data, account.to_data, "#{label}: the snapshot"

    row = Rewards::BalancesView.read(ACCOUNT)
    assert_equal [account.balance, account.reserved, account.debt, account.status],
                 row.values_at("balance", "reserved", "debt", "status"), "#{label}: the balances view"
    statement = Rewards::StatementView.read(ACCOUNT)
    assert_equal account.balance, statement["rows"].last["balance"], "#{label}: the statement" if statement["exists"]
    lots = Rewards::ExpiringLotsView.read(ACCOUNT)
    assert_equal account.lots.sum(&:remaining), lots.fetch("lots", []).sum { |lot| lot["points"] }, "#{label}: the expiring lots"
  end
end
