# frozen_string_literal: true

require_relative "../ledger"

module Ledger
  # Helpers for the tests of an app: handlers on their own, given/when/then on a runtime with a
  # memory store, controls (example data) and substitutes (a fixed clock).
  #
  #   require "ledger/testing"
  module Testing
    # The result of a handler on its own.
    HandlerResult = Struct.new(:events, :status, :reason, :entity, keyword_init: true) do
      def types = events.map(&:type)
      def accepted? = status == :accepted
      def rejected? = status == :rejected
    end

    # Given events, when a command: runs the handler of the command on the entity of the events.
    # It uses no message store, and the idempotence checks do not run. Gives the events, the
    # status, the reason and the entity after the new events.
    #
    #   result = Ledger::Testing.handle(AccountHandler, Deposit.new(account_id: "1", deposit_id: "d", amount: 5),
    #                                   given: [AccountOpened.new(account_id: "1", customer_id: "c")])
    #   assert_equal ["Deposited"], result.types
    def self.handle(handler_class, command, given: [], time: nil)
      command.metadata["commandTime"] = Message.format_time(time) if time
      entity = project(handler_class.projection, given)
      events, status, reason = handler_class.new(command, entity.copy).call
      HandlerResult.new(events: events, status: status, reason: reason,
                        entity: project(handler_class.projection, events, entity: entity))
    end

    # Applies events (messages or their stored form) to a new entity, or to `entity`.
    def self.project(projection_class, events, entity: projection_class.entity.new)
      projection = projection_class.new(entity)
      events.each { |event| projection.call(event.is_a?(MessageData) ? event : event.to_message_data) }
      entity
    end

    # A clock substitute: a fixed time that a test moves.
    #
    #   clock = Ledger::Testing::FixedClock.new("2026-01-01T00:00:00Z")
    #   runtime = Ledger::Runtime.new(..., clock: clock)
    #   clock.advance(60)
    class FixedClock
      attr_reader :now

      def initialize(time = Controls.time)
        @now = time.is_a?(String) ? Time.iso8601(time).utc : time.utc
      end

      def call = now

      def advance(seconds) = @now += seconds

      def set(time) = @now = time.is_a?(String) ? Time.iso8601(time).utc : time.utc
    end

    # Example data, the same in each run.
    module Controls
      # A UUID for a name: the same name gives the same UUID.
      def self.id(name = "example") = Ids.uuid5("controls/#{name}")

      def self.time(offset = 0) = Time.utc(2026, 1, 1) + offset

      def self.message_data(type: "Example", data: {}, metadata: {}, stream_name: "example-#{id}", position: 0)
        MessageData.new(id: id("#{stream_name}/#{position}"), type: type, stream_name: stream_name,
                        position: position, data: data, metadata: metadata, time: time)
      end
    end

    # Given/when/then on a runtime with a memory store and a fixed clock.
    #
    #   harness = Ledger::Testing::Harness.new(handlers: [AccountHandler], views: [Balances])
    #   harness.given("account-1", AccountOpened.new(account_id: "1", customer_id: "c"))
    #   result = harness.when(Deposit.new(account_id: "1", deposit_id: "d", amount: 5))
    #   harness.settle
    #   assert_equal %w[AccountOpened Deposited ledger.handled], harness.types("account-1")
    class Harness
      attr_reader :message_store, :runtime, :clock, :publisher, :host

      def initialize(clock: FixedClock.new, **runtime_options)
        @message_store = Stores::Memory.new
        @clock = clock
        @publisher = Publisher::Memory.new
        @runtime = Runtime.new(message_store: message_store, clock: clock, publisher: publisher, **runtime_options)
        @host = Host.new(runtime)
      end

      # Writes events to a stream, with no handler.
      def given(stream_name, *events)
        message_store.write(events.flatten.map { |event| event.is_a?(MessageData) ? event : event.to_message_data },
                            stream_name)
        self
      end

      # Sends a command. Gives its result.
      def when(command, **options) = runtime.send_command(command, **options)

      # Runs the consumers of the host until a run reads no message, then the clocks at the time of
      # the clock. Gives the counts of the outcomes.
      def settle(rounds: 50)
        totals = Hash.new(0)
        rounds.times do
          counts = host.consume
          break if counts.values.sum.zero?

          counts.each { |key, value| totals[key] += value }
        end
        totals
      end

      # The messages of a stream, in the stored form.
      def messages(stream_name) = message_store.read_stream(stream_name)

      def types(stream_name) = messages(stream_name).map(&:type)

      # The entity of a category and an ID, read with no cache.
      def entity(category, id)
        entity, = runtime.store_for(category).fetch(id, use_cache: false)
        entity
      end
    end
  end
end
