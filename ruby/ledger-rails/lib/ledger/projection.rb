# frozen_string_literal: true

module Ledger
  # Applies events to an entity. One `apply` block for each event type.
  #
  #   class AccountProjection < Ledger::Projection
  #     entity Account
  #
  #     apply Deposited do |deposited|
  #       entity.balance += deposited.amount
  #     end
  #   end
  #
  # An event of a type with no `apply` block does not change the entity.
  class Projection
    class << self
      def entity(klass = nil)
        @entity_class = klass if klass
        @entity_class || raise(ConfigurationError, "#{name} has no entity class")
      end

      def apply(event_class, &block)
        appliers[event_class.type] = [event_class, block]
      end

      def appliers = @appliers ||= {}

      def event_classes = appliers.values.map(&:first)
    end

    attr_reader :entity

    def initialize(entity)
      @entity = entity
    end

    # Applies one message of the stored form. Gives true when an `apply` block ran.
    def call(message_data)
      event_class, block = self.class.appliers[message_data.type]
      return false unless block

      instance_exec(event_class.build(message_data), &block)
      true
    end
  end
end
