# frozen_string_literal: true

require "test_helper"
require "ledger/testing"

class TestingKitTest < Minitest::Test
  include AccountFixture

  def opened = AccountOpened.new(account_id: "a1", customer_id: "c1")

  def test_handle_runs_a_handler_on_the_given_events
    result = Ledger::Testing.handle(Handler, Deposit.new(account_id: "a1", deposit_id: "d1", amount: 5), given: [opened])
    assert result.accepted?
    assert_equal ["Deposited"], result.types
    assert_equal 5, result.entity.balance
  end

  def test_handle_gives_a_rejection_and_its_reason
    result = Ledger::Testing.handle(Handler, Withdraw.new(account_id: "a1", withdrawal_id: "w1", amount: 5), given: [opened])
    assert result.rejected?
    assert_equal ["WithdrawalRejected"], result.types
    assert_equal "insufficient_funds", result.reason
    assert_equal 0, result.entity.balance
  end

  def test_handle_gives_the_command_a_time_and_the_events_have_it
    command = Deposit.new(account_id: "a1", deposit_id: "d1", amount: 5)
    result = Ledger::Testing.handle(Handler, command, given: [opened], time: "2026-03-01T10:00:00Z")
    assert_equal ["2026-03-01T10:00:00.000Z"], result.events.map { |event| event.metadata["commandTime"] }
    assert_equal Time.utc(2026, 3, 1, 10), Handler.new(command, Account.new).time
  end

  def test_the_time_of_a_command_without_command_time_is_its_stored_time
    command = Deposit.new(account_id: "a1", deposit_id: "d1", amount: 5)
    command.time = Time.utc(2026, 4, 1, 12)
    assert_equal Time.utc(2026, 4, 1, 12), Handler.new(command, Account.new).time
  end

  def test_project_applies_events_and_upcasts_the_stored_form
    old = Ledger::Testing::Controls.message_data(type: "Deposited", data: { "accountId" => "a1", "depositId" => "d", "value" => 7 },
                                                 metadata: { "schemaVersion" => 1 })
    entity = Ledger::Testing.project(Projection, [opened, old])
    assert_equal [7, "open"], [entity.balance, entity.status]
  end

  def test_controls_are_the_same_in_each_run
    assert_equal Ledger::Testing::Controls.id("x"), Ledger::Testing::Controls.id("x")
    refute_equal Ledger::Testing::Controls.id("x"), Ledger::Testing::Controls.id("y")
    assert_equal Time.utc(2026, 1, 1, 0, 1), Ledger::Testing::Controls.time(60)
  end

  def test_the_harness_runs_given_when_then_with_a_fixed_clock
    AccountActivity.clear
    harness = Ledger::Testing::Harness.new(handlers: [Handler, TransferHandler], processes: [TransferProcess],
                                           clocks: [TouchClock], views: [AccountActivity])
    harness.given("account-a1", opened)
    harness.given("account-b1", AccountOpened.new(account_id: "b1", customer_id: "c2"))
    assert_equal :accepted, harness.when(Deposit.new(account_id: "a1", deposit_id: "d1", amount: 50)).status

    harness.when(StartTransfer.new(transfer_id: "t1", source_id: "a1", target_id: "b1", amount: 20))
    counts = harness.settle
    assert_equal 3, counts[:processed]
    assert_equal [30, 20], [harness.entity(:account, "a1").balance, harness.entity(:account, "b1").balance]
    assert_equal %w[TransferStarted ledger.handled TransferCompleted ledger.handled], harness.types("transfer-t1")
    assert_equal({ "exists" => true, "deposits" => 1, "withdrawals" => 1, "version" => 3 }, AccountActivity.read("a1"))

    assert_equal Time.utc(2026, 1, 1), harness.clock.call
    harness.clock.advance(90)
    assert_equal Time.utc(2026, 1, 1, 0, 1, 30), harness.runtime.clock.call
    refute_empty harness.publisher.on("ledger.entity.account-a1")
  end
end
