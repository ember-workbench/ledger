# frozen_string_literal: true

# A small points domain for the Rails tests. It is not the demo.
module Points
  class Account < Ledger::Entity
    attribute :id, :string
    attribute :owner, :string
    attribute :balance, :integer, default: 0
    attribute :status, :string

    def open? = status == "open"
  end

  class Opened < Ledger::Event
    type "points.opened"
    attribute :account_id, :string, required: true
    attribute :owner, :string, required: true
  end

  class Credited < Ledger::Event
    type "points.credited"
    attribute :account_id, :string, required: true
    attribute :credit_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class Debited < Ledger::Event
    type "points.debited"
    attribute :account_id, :string, required: true
    attribute :debit_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class CreditRejected < Ledger::Event
    type "points.credit_rejected"
    attribute :account_id, :string
    attribute :credit_id, :string
    attribute :points, :integer
    attribute :reason, :string, required: true
  end

  class DebitRejected < Ledger::Event
    type "points.debit_rejected"
    attribute :account_id, :string
    attribute :debit_id, :string
    attribute :points, :integer
    attribute :reason, :string, required: true
  end

  class Open < Ledger::Command
    type "points.open"
    title "Open a points account"
    id_field :account_id
    allowed { |user, _context| !user.nil? }

    attribute :account_id, :string, required: true
    attribute :owner, :string, required: true
  end

  class Credit < Ledger::Command
    type "points.credit"
    title "Credit points"
    id_field :account_id
    entity_from :points_account
    reserve :credit_reference, field: :credit_id, rejection: CreditRejected
    rejects CreditRejected, reasons: %i[not_open]

    attribute :account_id, :string, required: true
    attribute :credit_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class Debit < Ledger::Command
    type "points.debit"
    title "Debit points"
    id_field :account_id
    entity_from :points_account
    mode :async
    rejects DebitRejected, reasons: %i[not_open insufficient_points]

    attribute :account_id, :string, required: true
    attribute :debit_id, :string, required: true
    attribute :points, :integer, required: true
  end

  class Projection < Ledger::Projection
    entity Account

    apply Opened do |opened|
      entity.id = opened.account_id
      entity.owner = opened.owner
      entity.status = "open"
    end

    apply(Credited) { |credited| entity.balance += credited.points }
    apply(Debited) { |debited| entity.balance -= debited.points }
  end

  class Handler < Ledger::Handler
    category :points
    projection Projection

    handle Open do |command, _account|
      write Opened.follow(command)
    end

    handle Credit do |command, account|
      next reject(CreditRejected, command, reason: :not_open) unless account.open?

      write Credited.follow(command)
    end

    handle Debit do |command, account|
      next reject(DebitRejected, command, reason: :not_open) unless account.open?
      next reject(DebitRejected, command, reason: :insufficient_points) if account.balance < command.points

      write Debited.follow(command)
    end
  end

  # An inline view in a table of the app. It writes in the transaction of the events.
  class BalanceRow < ActiveRecord::Base
    self.table_name = "points_balances"
  end

  class Balances < Ledger::View
    view_name :points_balances
    reads :points
    mode :inline

    def self.clear = BalanceRow.delete_all

    def self.change(event)
      row = BalanceRow.find_by!(account_id: event.account_id)
      return if row.version >= event.position

      row.update!(balance: yield(row.balance), version: event.position)
    end

    apply Opened do |opened|
      BalanceRow.find_or_create_by!(account_id: opened.account_id) { |row| row.assign_attributes(balance: 0, version: 0) }
    end

    apply(Credited) { |credited| Balances.change(credited) { |balance| balance + credited.points } }
    apply(Debited) { |debited| Balances.change(debited) { |balance| balance - debited.points } }
  end

  PRESENTER = Ledger::Presenter.new(:points_account, category: :points,
                                                     fields: { balance: :integer, status: :string },
                                                     allowed: ->(user, _id) { user == "alice" }) do |account, _at|
    { balance: account.balance, status: account.status }
  end
end
