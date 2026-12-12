# frozen_string_literal: true

module Ledger
  # Handles commands. One `handle` block for each command type. A block reads the entity and adds
  # events with `write`, or rejects the command with `reject`. The runtime writes the events after
  # the block, with the expected version of the entity stream.
  #
  #   class AccountHandler < Ledger::Handler
  #     category :account
  #     projection AccountProjection
  #
  #     handle Withdraw do |command, account|
  #       next reject(WithdrawalRejected, command, reason: :insufficient_funds) unless account.funds?(command.amount)
  #
  #       write Withdrawn.follow(command)
  #     end
  #   end
  class Handler
    class << self
      def category(name = nil)
        @category = Casing.camelize(name) if name
        @category || raise(ConfigurationError, "#{self.name} has no category")
      end

      def projection(klass = nil)
        @projection = klass if klass
        @projection || raise(ConfigurationError, "#{name} has no projection")
      end

      def handle(command_class, &block)
        command_class.category(category) unless command_class.category
        handlers[command_class.type] = [command_class, block]
      end

      def handlers = @handlers ||= {}

      def command_classes = handlers.values.map(&:first)
    end

    attr_reader :command, :entity, :events

    def initialize(command, entity)
      @command = command
      @entity = entity
      @events = []
      @rejection = nil
    end

    # The time of the command: the time of the runtime clock when the runtime wrote it, or the
    # time that the sender gave. Use it for the rules that need a time. It does not change when
    # the handler runs again.
    def time
      @time ||= begin
        value = command.metadata["commandTime"]
        value ? Time.iso8601(value) : (command.time || Time.now.utc)
      end
    end

    # Runs the block of the command. Gives the events and the status.
    def call
      _command_class, block = self.class.handlers.fetch(command.type)
      instance_exec(command, entity, &block)
      [events, @rejection ? :rejected : :accepted, @rejection]
    end

    # Adds an event to the result.
    def write(event)
      @events << event
      event
    end

    # Adds a rejection event that follows the command, with a reason.
    def reject(event_class, command, reason:, **values)
      @rejection = reason.to_s
      write(event_class.follow(command, reason: reason.to_s, **values))
    end
  end
end
