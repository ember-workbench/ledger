# frozen_string_literal: true

module Ledger
  module Conformance
    # Runs the store suite on a store adapter.
    #
    #   runner = Ledger::Conformance::StoreRunner.new(MyStore.new)
    #   runner.cases.each { |kase| runner.run(kase) }
    class StoreRunner
      ERRORS = { "expected_version" => ExpectedVersionError, "duplicate_message_id" => DuplicateMessageIdError }.freeze

      # Each operation has a private method `step_<operation>`, which gets the arguments of the step.
      OPERATIONS = %w[write read_stream read_category last_message stream_version message_by_id read_by_causation
                      group_hash time_of concurrent_write late_commit].freeze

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
        raise Failure, "The store suite has no operation #{operation}" unless OPERATIONS.include?(operation)

        __send__(:"step_#{operation}", args)
      end

      def step_write(args)
        messages = args.fetch("messages").map do |message|
          MessageData.new(id: message["id"], type: message["type"], data: message["data"] || {},
                          metadata: message["metadata"] || {})
        end
        store.write(messages, args.fetch("stream"), expected_version: args["expected_version"])
      end

      def step_read_stream(args)
        store.read_stream(args.fetch("stream"), **options(args, %w[position batch_size]))
             .map { |message| Conformance.message_hash(message) }
      end

      def step_read_category(args)
        options = options(args, %w[batch_size correlation consumer_group_member consumer_group_size])
        options[:position] = resolve_position(args["position"]) if args.key?("position")
        store.read_category(args.fetch("category"), **options).map { |message| Conformance.message_hash(message) }
      end

      def step_last_message(args) = Conformance.message_hash(store.last_message(args.fetch("stream")))

      def step_stream_version(args) = store.stream_version(args.fetch("stream"))

      def step_message_by_id(args) = Conformance.message_hash(store.message_by_id(args.fetch("id")))

      def step_read_by_causation(args)
        store.read_by_causation(args.fetch("id")).map { |message| Conformance.message_hash(message) }
      end

      def step_group_hash(args) = StreamName.group_hash(args.fetch("cardinal_id"))

      def options(args, keys) = args.slice(*keys).transform_keys(&:to_sym)

      def resolve_position(value)
        return value unless value.is_a?(Hash)

        message = store.message_by_id(value.fetch("after"))
        raise Failure, "No message has the ID #{value['after']}" unless message

        message.global_position + 1
      end

      def step_time_of(args)
        time = store.message_by_id(args.fetch("id"))&.time
        { "utc" => time.respond_to?(:utc?) && time.utc?,
          "within_seconds_of_now" => time && (Time.now.utc - time).abs <= 60 ? 60 : nil }
      end

      def step_concurrent_write(args)
        stream = args.fetch("stream")
        gate = Queue.new
        threads = Array.new(args.fetch("writers")) { concurrent_writer(stream, args["expected_version"], gate) }
        threads.size.times { gate << :go }
        outcomes = threads.map(&:value)
        { "succeeded" => outcomes.count(:ok), "expected_version_errors" => outcomes.count(:conflict) }
      end

      # A thread that writes one message when the gate opens. Its value is :ok or :conflict.
      def concurrent_writer(stream, expected_version, gate)
        Thread.new do
          adapter = @store_factory.call
          gate.pop
          adapter.write([MessageData.new(type: "Concurrent", data: {})], stream, expected_version: expected_version)
          :ok
        rescue ExpectedVersionError
          :conflict
        end
      end

      def step_late_commit(args)
        category = args.fetch("category")
        commit = Queue.new
        transaction_a = late_transaction("#{category}-1", commit)
        transaction_b = Thread.new do
          @store_factory.call.write([MessageData.new(type: "Early", data: {})], "#{category}-2")
        end
        sleep 0.3

        seen = []
        next_position = read_new(category, 1, seen)
        commit << :commit
        transaction_a.join
        transaction_b.join
        read_new(category, next_position, seen)
        { "seen" => seen.uniq.size }
      end

      # A thread with a transaction that wrote one message. It commits when `commit` gets an item.
      def late_transaction(stream, commit)
        written = Queue.new
        thread = Thread.new do
          adapter = @store_factory.call
          adapter.transaction do
            adapter.write([MessageData.new(type: "Late", data: {})], stream)
            written << :written
            commit.pop
          end
        ensure
          written << :ended
        end
        thread.report_on_exception = false
        # A transaction that fails before its write gives its error here.
        thread.join if written.pop == :ended
        thread
      end

      # Adds the ID of each message from the position to `seen`. Gives the next position.
      def read_new(category, position, seen)
        store.read_category(category, position: position).each do |message|
          seen << message.id
          position = message.global_position + 1
        end
        position
      end
    end
  end
end
