# frozen_string_literal: true

# The account fixture of the runtime suite (conformance/runtime/fixture.md).
module AccountFixture
  class Account < Ledger::Entity
    schema_version 1
    snapshot every: 10

    attribute :id, :string
    attribute :customer_id, :string
    attribute :balance, :integer, default: 0
    attribute :status, :string

    def open? = status == "open"
    def closed? = status == "closed"
    def funds?(amount) = balance >= amount
  end

  # Events

  class AccountOpened < Ledger::Event
    type "AccountOpened"
    attribute :account_id, :string, required: true
    attribute :customer_id, :string, required: true
  end

  class Deposited < Ledger::Event
    type "Deposited"
    schema_version 2
    upcast(from: 1) { |data| data.merge("amount" => data.delete("value")) }

    attribute :account_id, :string, required: true
    attribute :deposit_id, :string, required: true
    attribute :amount, :integer, required: true
  end

  class Withdrawn < Ledger::Event
    type "Withdrawn"
    attribute :account_id, :string, required: true
    attribute :withdrawal_id, :string, required: true
    attribute :amount, :integer, required: true
  end

  class AccountClosed < Ledger::Event
    type "AccountClosed"
    attribute :account_id, :string, required: true
  end

  class OpenRejected < Ledger::Event
    type "OpenRejected"
    attribute :account_id, :string
    attribute :customer_id, :string
    attribute :reason, :string, required: true
  end

  class DepositRejected < Ledger::Event
    type "DepositRejected"
    attribute :account_id, :string
    attribute :deposit_id, :string
    attribute :amount, :integer
    attribute :reason, :string, required: true
  end

  class WithdrawalRejected < Ledger::Event
    type "WithdrawalRejected"
    attribute :account_id, :string
    attribute :withdrawal_id, :string
    attribute :amount, :integer
    attribute :reason, :string, required: true
  end

  class CloseRejected < Ledger::Event
    type "CloseRejected"
    attribute :account_id, :string
    attribute :reason, :string, required: true
  end

  # Commands

  class Open < Ledger::Command
    type "account.open"
    id_field :account_id
    rejects OpenRejected, reasons: %i[already_open]

    attribute :account_id, :string, required: true
    attribute :customer_id, :string, required: true
  end

  class Deposit < Ledger::Command
    type "account.deposit"
    id_field :account_id
    reserve :deposit_reference, field: :deposit_id, rejection: DepositRejected
    rejects DepositRejected, reasons: %i[not_open]

    attribute :account_id, :string, required: true
    attribute :deposit_id, :string, required: true
    attribute :amount, :integer, required: true
  end

  class Withdraw < Ledger::Command
    type "account.withdraw"
    id_field :account_id
    rejects WithdrawalRejected, reasons: %i[not_open insufficient_funds]

    attribute :account_id, :string, required: true
    attribute :withdrawal_id, :string, required: true
    attribute :amount, :integer, required: true
  end

  class Close < Ledger::Command
    type "account.close"
    id_field :account_id
    rejects CloseRejected, reasons: %i[not_open balance_not_zero]

    attribute :account_id, :string, required: true
  end

  class Touch < Ledger::Command
    type "account.touch"
    id_field :account_id

    attribute :account_id, :string, required: true
  end

  class Projection < Ledger::Projection
    entity Account

    apply AccountOpened do |opened|
      entity.id = opened.account_id
      entity.customer_id = opened.customer_id
      entity.status = "open"
    end

    apply Deposited do |deposited|
      entity.balance += deposited.amount
    end

    apply Withdrawn do |withdrawn|
      entity.balance -= withdrawn.amount
    end

    apply AccountClosed do |_closed|
      entity.status = "closed"
    end
  end

  class Handler < Ledger::Handler
    category :account
    projection Projection

    handle Open do |command, account|
      next reject(OpenRejected, command, reason: :already_open) if account.open? || account.closed?

      write AccountOpened.follow(command)
    end

    handle Deposit do |command, account|
      next reject(DepositRejected, command, reason: :not_open) unless account.open?

      write Deposited.follow(command)
    end

    handle Withdraw do |command, account|
      next reject(WithdrawalRejected, command, reason: :not_open) unless account.open?
      next reject(WithdrawalRejected, command, reason: :insufficient_funds) unless account.funds?(command.amount)

      write Withdrawn.follow(command)
    end

    handle Close do |command, account|
      next reject(CloseRejected, command, reason: :not_open) unless account.open?
      next reject(CloseRejected, command, reason: :balance_not_zero) unless account.balance.zero?

      write AccountClosed.follow(command)
    end

    handle Touch do |_command, _account|
      nil
    end
  end

  # The transfer component

  class Transfer < Ledger::Entity
    attribute :id, :string
    attribute :source_id, :string
    attribute :target_id, :string
    attribute :amount, :integer, default: 0
    attribute :status, :string
    attribute :reason, :string

    def started? = status == "started"
  end

  class TransferStarted < Ledger::Event
    type "TransferStarted"
    attribute :transfer_id, :string, required: true
    attribute :source_id, :string, required: true
    attribute :target_id, :string, required: true
    attribute :amount, :integer, required: true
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

  class StartTransfer < Ledger::Command
    type "transfer.start"
    id_field :transfer_id

    attribute :transfer_id, :string, required: true
    attribute :source_id, :string, required: true
    attribute :target_id, :string, required: true
    attribute :amount, :integer, required: true
  end

  class CompleteTransfer < Ledger::Command
    type "transfer.complete"
    id_field :transfer_id

    attribute :transfer_id, :string, required: true
  end

  class FailTransfer < Ledger::Command
    type "transfer.fail"
    id_field :transfer_id

    attribute :transfer_id, :string, required: true
    attribute :reason, :string, required: true
  end

  class TransferProjection < Ledger::Projection
    entity Transfer

    apply TransferStarted do |started|
      entity.id = started.transfer_id
      entity.source_id = started.source_id
      entity.target_id = started.target_id
      entity.amount = started.amount
      entity.status = "started"
    end

    apply TransferCompleted do |_completed|
      entity.status = "completed"
    end

    apply TransferFailed do |failed|
      entity.status = "failed"
      entity.reason = failed.reason
    end
  end

  class TransferHandler < Ledger::Handler
    category :transfer
    projection TransferProjection

    handle StartTransfer do |command, transfer|
      write TransferStarted.follow(command) if transfer.status.nil?
    end

    handle CompleteTransfer do |command, transfer|
      write TransferCompleted.follow(command) if transfer.started?
    end

    handle FailTransfer do |command, transfer|
      write TransferFailed.follow(command) if transfer.started?
    end
  end

  # The views. The rows are in memory.

  class Rows
    def initialize
      @rows = {}
      @lock = Mutex.new
    end

    def clear = @lock.synchronize { @rows.clear }

    def read(id) = @lock.synchronize { @rows[id] ? @rows[id].merge("exists" => true) : { "exists" => false } }

    def all = @lock.synchronize { @rows.transform_values(&:dup) }

    # Changes a row with the event, unless the row has the event already.
    def change(id, event, start: nil)
      @lock.synchronize do
        row = @rows[id] ||= start&.dup
        next if row.nil? || row["version"] >= event.position

        yield row
        row["version"] = event.position
      end
    end
  end

  class AccountBalances < Ledger::View
    view_name :account_balances
    reads :account
    mode :inline

    ROWS = Rows.new

    def self.clear = ROWS.clear
    def self.read(id) = ROWS.read(id)
    def self.open_ids = ROWS.all.select { |_id, row| row["status"] == "open" }.keys.sort

    apply AccountOpened do |opened|
      ROWS.change(opened.account_id, opened, start: { "balance" => 0, "status" => "open", "version" => -1 }) { nil }
    end

    apply Deposited do |deposited|
      raise "The view fails on a deposit of 13" if deposited.amount == 13

      ROWS.change(deposited.account_id, deposited) { |row| row["balance"] += deposited.amount }
    end

    apply Withdrawn do |withdrawn|
      ROWS.change(withdrawn.account_id, withdrawn) { |row| row["balance"] -= withdrawn.amount }
    end

    apply AccountClosed do |closed|
      ROWS.change(closed.account_id, closed) { |row| row["status"] = "closed" }
    end
  end

  class AccountActivity < Ledger::View
    view_name :account_activity
    reads :account

    ROWS = Rows.new
    START = { "deposits" => 0, "withdrawals" => 0, "version" => -1 }.freeze

    def self.clear = ROWS.clear
    def self.read(id) = ROWS.read(id)

    apply Deposited do |deposited|
      ROWS.change(deposited.account_id, deposited, start: START) { |row| row["deposits"] += 1 }
    end

    apply Withdrawn do |withdrawn|
      ROWS.change(withdrawn.account_id, withdrawn, start: START) { |row| row["withdrawals"] += 1 }
    end
  end

  # The process

  class TransferProcess < Ledger::Process
    process_name :transfer
    reads :transfer
    reads :account, correlation: :transfer

    on TransferStarted do |started|
      send_command Withdraw.new(account_id: started.source_id, withdrawal_id: started.transfer_id,
                                amount: started.amount)
    end

    on Withdrawn do |withdrawn|
      transfer = fetch(:transfer, correlation_id)
      send_command Deposit.new(account_id: transfer.target_id, deposit_id: transfer.id, amount: withdrawn.amount)
    end

    on WithdrawalRejected do |rejected|
      send_command FailTransfer.new(transfer_id: correlation_id, reason: rejected.reason)
    end

    on Deposited do |deposited|
      send_command CompleteTransfer.new(transfer_id: correlation_id) if deposited.deposit_id == correlation_id
    end

    on DepositRejected do |rejected|
      next unless rejected.deposit_id == correlation_id

      transfer = fetch(:transfer, correlation_id)
      send_command Deposit.new(account_id: transfer.source_id, deposit_id: "#{transfer.id}+refund",
                               amount: transfer.amount)
      send_command FailTransfer.new(transfer_id: transfer.id, reason: rejected.reason)
    end
  end

  # The clock

  class TouchClock < Ledger::Clock
    clock_name :touch
    every 60

    def tick(_now)
      AccountBalances.open_ids.each { |id| send_command Touch.new(account_id: id) }
    end
  end

  PRESENTER = Ledger::Presenter.new(:account, category: :account,
                                              fields: { balance: :integer, status: :string }) do |account, _at|
    { balance: account.balance, status: account.status }
  end

  # A runtime with empty views.
  def self.runtime(message_store, **options)
    AccountBalances.clear
    AccountActivity.clear
    Ledger::Runtime.new(message_store: message_store, handlers: [Handler, TransferHandler], presenters: [PRESENTER],
                        views: [AccountBalances, AccountActivity], processes: [TransferProcess],
                        clocks: [TouchClock], **options)
  end
end
