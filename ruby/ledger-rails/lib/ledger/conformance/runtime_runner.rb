# frozen_string_literal: true

module Ledger
  module Conformance
    # Runs the runtime suite on the account fixture (conformance/runtime/fixture.md).
    #
    #   runner = Ledger::Conformance::RuntimeRunner.new(
    #     store: Ledger::Stores::Memory.new,
    #     runtime: ->(store) { Ledger::Runtime.new(message_store: store, handlers: [...], presenters: [...]) },
    #     projection: AccountFixture::Projection
    #   )
    #
    # The store must respond to `clear!`: each case starts with an empty message store.
    #
    # `clock` is the clock of the runtime, for the `time` step: a Ledger::Testing::FixedClock that
    # the runtime factory gives to the runtime.
    class RuntimeRunner # rubocop:disable Metrics/ClassLength -- one class in each language: the three are easy to compare
      # Each operation has a private method `step_<operation>`, which gets the arguments of the step.
      OPERATIONS = %w[send time consume result entity present stream write_raw compare_entity causation contract
                      run_host rewind shared_position view rebuild_view clock cloud_event streams read replay
                      drop_snapshots].freeze

      attr_reader :store, :projection

      def initialize(store:, runtime:, projection:, clock: nil)
        @store = store
        @runtime_factory = runtime
        @projection = projection
        @clock = clock
      end

      def cases = Conformance.load_cases("runtime")

      def run(kase)
        store.clear!
        @runtime = @runtime_factory.call(store)
        @host = Host.new(@runtime)
        @named_hosts = {}
        vars = {}
        kase.fetch("steps").each_with_index { |raw, index| run_step(raw, vars, "step #{index + 1}") }
      end

      private

      def inspector = Inspector.new(@runtime)

      def run_step(raw, vars, label, index = nil)
        return run_repeat(raw["repeat"], vars, label) if raw.key?("repeat")

        step = Placeholders.substitute(raw, vars, index)
        operation, arguments = step.find { |key, _| key != "expect" }
        actual = perform(operation, arguments || {})
        check_step(operation, step["expect"], actual, "#{label} (#{operation})") if step["expect"]
      end

      def run_repeat(repeat, vars, label)
        Integer(repeat.fetch("times")).times do |n|
          run_step(repeat.fetch("step"), vars, "#{label} (repeat #{n})", n)
        end
      end

      def check_step(operation, expect, actual, label)
        # The contract lists are compared as sets: the runner sorts both sides.
        expect = expect.transform_values { |value| value.is_a?(Array) ? value.sort : value } if operation == "contract"
        if expect.is_a?(Hash) && expect.key?("count_at_least")
          minimum = expect["count_at_least"]
          raise Failure, "#{label}: expected at least #{minimum}, got #{actual['count']}" if actual["count"] < minimum

          expect = expect.except("count_at_least")
        end
        Matching.check!(expect, actual, label)
      end

      def perform(operation, args)
        raise Failure, "The runtime suite has no operation #{operation}" unless OPERATIONS.include?(operation)

        __send__(:"step_#{operation}", args)
      end

      def step_time(args)
        raise Failure, "The runner has no clock: give clock: to the runner" unless @clock

        @clock.set(args)
        nil
      end

      def step_result(args) = result_hash(@runtime.result(args.fetch("id")))

      def step_present(args) = @runtime.present(args.fetch("name"), args.fetch("id"))

      def step_write_raw(args)
        message = MessageData.new(type: args.fetch("type"), data: args["data"] || {}, metadata: args["metadata"] || {})
        store.write([message], args.fetch("stream"))
        nil
      end

      def step_rewind(args)
        host_of(args).rewind(args.fetch("name"))
        nil
      end

      def step_view(args) = @runtime.view_named(args.fetch("name")).read(args.fetch("id"))

      def step_rebuild_view(args) = { "applied" => @runtime.rebuild_view(args.fetch("name")) }

      def step_clock(args)
        @runtime.tick(args.fetch("name"), Time.iso8601(args.fetch("at"))).transform_keys(&:to_s)
      end

      def step_streams(args) = inspector.streams(args.fetch("category"))

      def step_read(args) = inspector.read(args.fetch("name"), position: args["position"], limit: args["limit"] || 100)

      def step_replay(args) = inspector.replay(args.fetch("stream"))

      def step_drop_snapshots(args)
        { "dropped" => inspector.drop_snapshots(args.fetch("category"), args["id"]) }
      end

      def step_send(args)
        interfere(args["interfere"].to_i)
        begin
          result = send_command(args)
        rescue Failure
          raise
        rescue StandardError => e
          return { "status" => "error", "error" => e.message }
        end
        result_hash(result)
      ensure
        @runtime.before_entity_write = nil
      end

      def send_command(args)
        metadata = args["time"] ? { "commandTime" => Message.format_time(args["time"]) } : {}
        @runtime.send_command(args.fetch("type"), data: args["data"] || {}, id: args["id"], mode: args["mode"],
                                                  metadata: metadata)
      end

      # Writes a message of another writer before each of the next `count` writes of events.
      def interfere(count)
        return unless count.positive?

        @runtime.before_entity_write = lambda do |stream|
          next unless count.positive?

          count -= 1
          store.write([MessageData.new(type: "ledger.test.interference", data: {})], stream)
        end
      end

      def result_hash(result)
        { "status" => result.status.to_s, "events" => result.events.map(&:type), "reason" => result.reason,
          "replayed" => result.replayed, "attempts" => result.attempts }
      end

      def step_consume(args)
        consumer = Consumer.new(message_store: store, category: args.fetch("category"), name: "conformance")
        counts = consumer.run_once { |message| @runtime.consume_command(message) }
        { "handled" => counts[:handled], "skipped" => counts[:skipped], "unfinished" => counts[:unfinished] }
      end

      def new_store(category = nil)
        return Store.new(message_store: store, projection: projection, category: "account") if category.nil?

        Store.new(message_store: store, projection: @runtime.store_for(category).projection, category: category)
      end

      def step_entity(args)
        id = args.fetch("id")
        entity, version, info = new_store(args["category"]).fetch(id, use_cache: false,
                                                                      schema_version: args["schema_version"])
        entity.to_data.merge("version" => version, "snapshot_used" => info.snapshot_used)
      end

      def step_compare_entity(args)
        id = args.fetch("id")
        with_snapshots, _version, info = new_store.fetch(id, use_cache: false)
        full, = new_store.fetch(id, use_cache: false, snapshots: false)
        equal = with_snapshots.to_data == full.to_data && with_snapshots.command_position == full.command_position
        { "equal" => equal, "snapshot_used" => info.snapshot_used }
      end

      def step_stream(args)
        name = args.fetch("name")
        messages = []
        position = 0
        loop do
          batch = store.read_stream(name, position: position, batch_size: 500)
          messages.concat(batch)
          break if batch.size < 500

          position = batch.last.position + 1
        end
        { "types" => messages.map(&:type), "count" => messages.size }
      end

      def step_causation(args)
        store.read_stream(args.fetch("stream"), position: args.fetch("position"), batch_size: 1).first&.metadata || {}
      end

      # The host of a step: the host of the case, or a member of a group. A member with a name in
      # `host` goes on.
      def host_of(args)
        return @host unless args.key?("size")

        host = @named_hosts[args["host"]] ||
               Host.new(@runtime, group_member: args.fetch("member"), group_size: args.fetch("size"))
        @named_hosts[args["host"]] = host if args.key?("host")
        host
      end

      # Writes the global position of a message to a stream, in the form of Ledger 0.1.
      def step_shared_position(args)
        id = args.fetch("message")
        message = store.message_by_id(id) || raise(Failure, "No message has the ID #{id}")
        store.write([MessageData.new(type: Consumer::POSITION_TYPE, data: { "position" => message.global_position })],
                    args.fetch("stream"))
        nil
      end

      # Runs the consumers of a host until a run reads no message. A member that the group does not
      # have gives an error.
      def step_run_host(args)
        begin
          host = host_of(args)
        rescue ConfigurationError => e
          return { "status" => "error", "error" => e.message }
        end
        totals = Hash.new(0)
        50.times do
          counts = host.consume
          break if counts.values.sum.zero?

          counts.each { |key, value| totals[key.to_s] += value }
        end
        %w[handled skipped applied processed ignored unfinished].to_h { |key| [key, totals[key]] }
      end

      def step_cloud_event(args)
        message = store.read_stream(args.fetch("stream"), position: args.fetch("position"), batch_size: 1).first
        CloudEvents.from(message, source: args.fetch("source"))
      end

      def step_contract(_args)
        contract = Contract.new(@runtime).to_h
        {
          "commands" => contract["commands"].map { |command| command["type"] }.sort,
          "events" => contract["events"].map { |event| event["type"] }.sort,
          "presenters" => contract["presenters"].map { |presenter| presenter["name"] }.sort
        }
      end
    end
  end
end
