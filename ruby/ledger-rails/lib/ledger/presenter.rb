# frozen_string_literal: true

module Ledger
  # A presenter gives the client some fields of an entity. The client does not get the entity, so
  # the entity can change with no change to the client.
  #
  #   Ledger::Presenter.new(:account, category: :account, fields: { balance: :integer },
  #                         allowed: ->(user, id) { user.account_ids.include?(id) }) do |account, at|
  #     { balance: account.balance }
  #   end
  #
  # `allowed` is the policy of the HTTP endpoint and of the entity topic. A presenter with no
  # policy is not served over HTTP.
  class Presenter
    attr_reader :name, :category, :fields, :block, :policy

    def initialize(name, category:, fields: {}, allowed: nil, &block)
      @name = name.to_s
      @category = Casing.camelize(category)
      @fields = fields
      @policy = allowed
      @block = block
    end

    def allowed?(user, id) = policy ? policy.call(user, id) == true : false

    def call(entity, at)
      block.call(entity, at).to_h { |key, value| [Casing.camelize(key), value] }
    end

    def contract_fields
      fields.map { |name, type| { "name" => Casing.camelize(name), "type" => type.to_s } }
    end
  end
end
