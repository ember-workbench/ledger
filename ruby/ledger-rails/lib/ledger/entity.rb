# frozen_string_literal: true

module Ledger
  # The state of one stream. A projection builds it, and the store saves it as a snapshot. It has
  # the role that DDD calls an aggregate.
  #
  #   class Account < Ledger::Entity
  #     schema_version 1
  #     snapshot every: 100
  #
  #     attribute :balance, :integer, default: 0
  #
  #     def funds?(amount) = balance >= amount
  #   end
  #
  # The methods of an entity take the time as an argument. An entity does not read the clock.
  class Entity
    include Attributes

    # The position of the last command of this entity that a handler handled, in the command
    # stream of the entity. The runtime uses it for idempotence check 2. It is -1 before the
    # first command.
    attr_writer :command_position

    def command_position = @command_position || -1

    class << self
      def schema_version(value = nil)
        @schema_version = Integer(value) if value
        @schema_version || 1
      end

      # Write a snapshot after `every` events.
      def snapshot(every:)
        @snapshot_interval = Integer(every)
      end

      def snapshot_interval = @snapshot_interval
    end

    # A deep copy, through the stored form. The stored form has the value of a json attribute, and
    # each string, itself, so it is copied too.
    def copy
      other = self.class.from_data(Attributes.deep_copy(to_data))
      other.command_position = command_position
      other
    end
  end
end
