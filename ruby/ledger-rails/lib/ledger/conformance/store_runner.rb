# frozen_string_literal: true

module Ledger
  module Conformance
    # Runs the store suite on a store adapter.
    #
    #   runner = Ledger::Conformance::StoreRunner.new(MyStore.new)
    #   runner.cases.each { |kase| runner.run(kase) }
    class StoreRunner
      ERRORS = { "expected_version" => ExpectedVersionError, "duplicate_message_id" => DuplicateMessageIdError }.freeze

      attr_reader :store

      # `store_factory` gives a new adapter. A thread of a concurrent step uses its own adapter
      # when the adapter needs one connection per thread.
      def initialize(store, store_factory: nil)
        @store = store
        @store_factory = store_factory || -> { store }
      end

      def cases = Conformance.load_cases("store")

      def capabilities = store.respond_to?(:capabilities) ? store.capabilities.map(&:to_s) : []

      def supported?(kase) = (Array(kase["capabilities"]) - capabilities).empty?

      def run(kase)
        vars = {}
        @ids = vars
        kase.fetch("steps").each_with_index do |raw, index|
          step = Placeholders.substitute(raw, vars)
          operation, arguments = step.find { |key, _| !%w[returns raises].include?(key) }
          label = "step #{index + 1} (#{operation})"
          if step.key?("raises")
            expect_raise(step["raises"], label) { perform(operation, arguments || {}) }
          else
            actual = perform(operation, arguments || {})
            Matching.check!(step["returns"], actual, label) if step.key?("returns")
          end
        end
      end

      private

      def expect_raise(kind, label)
        error_class = ERRORS.fetch(kind)
        begin
          yield
        rescue error_class
          return
        end
        raise Failure, "#{label}: expected the error #{kind}"
      end

      def perform(operation, args)
        case operation
        when "write"
          messages = args.fetch("messages").map do |message|
            MessageData.new(id: message["id"], type: message["type"], data: message["data"] || {},
                            metadata: message["metadata"] || {})
          end
          store.write(messages, args.fetch("stream"), expected_version: args["expected_version"])
        when "read_stream"
          store.read_stream(args.fetch("stream"), **options(args, %w[position batch_size]))
               .map { |message| Conformance.message_hash(message) }
        when "read_category"
          options = options(args, %w[batch_size correlation consumer_group_member consumer_group_size])
          options[:position] = resolve_position(args["position"]) if args.key?("position")
          store.read_category(args.fetch("category"), **options).map { |message| Conformance.message_hash(message) }
        when "last_message" then Conformance.message_hash(store.last_message(args.fetch("stream")))
        when "stream_version" then store.stream_version(args.fetch("stream"))
        when "message_by_id" then Conformance.message_hash(store.message_by_id(args.fetch("id")))
        when "read_by_causation"
          store.read_by_causation(args.fetch("id")).map { |message| Conformance.message_hash(message) }
        when "group_hash" then StreamName.group_hash(args.fetch("cardinal_id"))
        when "time_of" then time_of(args.fetch("id"))
        when "concurrent_write" then concurrent_write(args)
        when "late_commit" then late_commit(args.fetch("category"))
        else raise Failure, "The store suite has no operation #{operation}"
        end
      end

      def options(args, keys) = args.slice(*keys).transform_keys(&:to_sym)

      def resolve_position(value)
        return value unless value.is_a?(Hash)

        message = store.message_by_id(value.fetch("after"))
        raise Failure, "No message has the ID #{value['after']}" unless message

        message.global_position + 1
      end

      def time_of(id)
        time = store.message_by_id(id)&.time
        { "utc" => time.respond_to?(:utc?) && time.utc?,
          "within_seconds_of_now" => time && (Time.now.utc - time).abs <= 60 ? 60 : nil }
      end

      def concurrent_write(args)
        stream = args.fetch("stream")
        expected = args["expected_version"]
        gate = Queue.new
        threads = Array.new(args.fetch("writers")) do
          Thread.new do
            adapter = @store_factory.call
            gate.pop
            adapter.write([MessageData.new(type: "Concurrent", data: {})], stream, expected_version: expected)
            :ok
          rescue ExpectedVersionError
            :conflict
          end
        end
        threads.size.times { gate << :go }
        outcomes = threads.map(&:value)
        { "succeeded" => outcomes.count(:ok), "expected_version_errors" => outcomes.count(:conflict) }
      end

      def late_commit(category)
        written = Queue.new
        commit = Queue.new
        transaction_a = Thread.new do
          adapter = @store_factory.call
          adapter.transaction do
            adapter.write([MessageData.new(type: "Late", data: {})], "#{category}-1")
            written << :written
            commit.pop
          end
        ensure
          written << :ended
        end
        transaction_a.report_on_exception = false
        # A transaction that fails before its write gives its error here.
        transaction_a.join if written.pop == :ended
        transaction_b = Thread.new do
          @store_factory.call.write([MessageData.new(type: "Early", data: {})], "#{category}-2")
        end
        sleep 0.3

        seen = []
        next_position = 1
        read = lambda do
          store.read_category(category, position: next_position).each do |message|
            seen << message.id
            next_position = message.global_position + 1
          end
        end
        read.call
        commit << :commit
        transaction_a.join
        transaction_b.join
        read.call
        { "seen" => seen.uniq.size }
      end
    end
  end
end
