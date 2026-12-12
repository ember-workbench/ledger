# frozen_string_literal: true

module Ledger
  # A process: a handler of events that sends commands. Its state is an entity with its own
  # stream, for example `transfer-<id>`, that its own commands change.
  #
  #   class TransferProcess < Ledger::Process
  #     process_name :transfer
  #     reads :transfer
  #     reads :account, correlation: :transfer
  #
  #     on TransferStarted do |started|
  #       send_command Withdraw.new(account_id: started.source_id, withdrawal_id: started.transfer_id,
  #                                 amount: started.amount)
  #     end
  #
  #     on Withdrawn do |withdrawn|
  #       transfer = fetch(:transfer, correlation_id)
  #       send_command Deposit.new(account_id: transfer.target_id, deposit_id: transfer.id, amount: withdrawn.amount)
  #     end
  #   end
  #
  # The host runs a consumer for each category that the process reads, named after the process.
  # `correlation:` reads only the events with a `correlationStreamName` of that category.
  #
  # Each command gets a deterministic ID from the process name, the event ID and a key: by
  # default the index of the command in the block. When the process gets an event again, it sends the same IDs, and the runtime replays
  # the first results. The commands carry the causation of the event and a correlation stream:
  # by default the correlation of the event, or the stream of the event.
  class Process
    Source = Struct.new(:category, :correlation, keyword_init: true)

    class << self
      def process_name(value = nil)
        @process_name = value.to_s if value
        @process_name || raise(ConfigurationError, "#{name} has no process_name")
      end

      # A category that the process reads. `correlation:` reads only the events with a
      # correlation stream of that category.
      def reads(category, correlation: nil)
        sources << Source.new(category: Casing.camelize(category), correlation: correlation && Casing.camelize(correlation))
      end

      def sources = @sources ||= []

      def on(event_class, &block)
        handlers[event_class.type] = [event_class, block]
      end

      def handlers = @handlers ||= {}
    end

    attr_reader :runtime, :event

    def initialize(runtime)
      @runtime = runtime
    end

    # Runs the block of the event type. Gives true when a block ran.
    def call(message_data)
      event_class, block = self.class.handlers[message_data.type]
      return false unless block

      @event = event_class.build(message_data)
      @index = 0
      instance_exec(@event, &block)
      true
    end

    # Sends a command with a deterministic ID. Gives its result.
    def send_command(command, correlation: correlation_stream, key: @index, mode: nil)
      id = Ids.uuid5("process/#{self.class.process_name}/#{event.id}/#{key}")
      @index += 1
      metadata = Message.follow_metadata(event).merge(command.metadata)
      metadata["correlationStreamName"] = correlation if correlation
      runtime.send_command(command, id: id, mode: mode, metadata: metadata)
    end

    # The correlation stream of the event, or the stream of the event.
    def correlation_stream = event.metadata["correlationStreamName"] || event.stream_name

    # The ID of the correlation stream: for example the transfer ID.
    def correlation_id = StreamName.id(correlation_stream)

    # Reads an entity.
    def fetch(category, id)
      entity, = runtime.store_for(category).fetch(id)
      entity
    end
  end
end
