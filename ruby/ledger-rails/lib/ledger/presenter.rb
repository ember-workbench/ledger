# frozen_string_literal: true

module Ledger
  # A presenter gives the client some fields of an entity. The client does not get the entity, so
  # the entity can change with no change to the client.
  #
  #   Ledger::Presenter.new(:account, category: :account, fields: { balance: :integer }) do |account, at|
  #     { balance: account.balance }
  #   end
  class Presenter
    attr_reader :name, :category, :fields, :block

    def initialize(name, category:, fields: {}, &block)
      @name = name.to_s
      @category = Casing.camelize(category)
      @fields = fields
      @block = block
    end

    def call(entity, at)
      block.call(entity, at).to_h { |key, value| [Casing.camelize(key), value] }
    end

    def contract_fields
      fields.map { |name, type| { "name" => Casing.camelize(name), "type" => type.to_s } }
    end
  end
end
