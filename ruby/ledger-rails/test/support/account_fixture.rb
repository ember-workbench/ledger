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

  PRESENTER = Ledger::Presenter.new(:account, category: :account,
                                              fields: { balance: :integer, status: :string }) do |account, _at|
    { balance: account.balance, status: account.status }
  end

  def self.runtime(message_store)
    Ledger::Runtime.new(message_store: message_store, handlers: [Handler], presenters: [PRESENTER])
  end
end
