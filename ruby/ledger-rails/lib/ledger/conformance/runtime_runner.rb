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
    class RuntimeRunner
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

      def set_time(value)
        raise Failure, "The runner has no clock: give clock: to the runner" unless @clock

        @clock.set(value)
        nil
      end

      def run_step(raw, vars, label, index = nil)
        if raw.key?("repeat")
          repeat = raw["repeat"]
          Integer(repeat.fetch("times")).times do |n|
            run_step(repeat.fetch("step"), vars, "#{label} (repeat #{n})", n)
          end
          return
        end

        step = Placeholders.substitute(raw, vars, index)
        operation, arguments = step.find { |key, _| key != "expect" }
        actual = perform(operation, arguments || {})
        expect = step["expect"]
        return unless expect

        expect = expect.dup
        expect = expect.transform_values { |value| value.is_a?(Array) ? value.sort : value } if operation == "contract"
        if expect.is_a?(Hash) && expect.key?("count_at_least")
          minimum = expect.delete("count_at_least")
          raise Failure, "#{label} (#{operation}): expected at least #{minimum}, got #{actual['count']}" if actual["count"] < minimum
        end
        Matching.check!(expect, actual, "#{label} (#{operation})")
      end

      def perform(operation, args)
        case operation
        when "send" then send_command(args)
        when "time" then set_time(args)
        when "consume" then consume(args.fetch("category"))
        when "result" then result_hash(@runtime.result(args.fetch("id")))
        when "entity" then entity(args.fetch("id"), category: args["category"], schema_version: args["schema_version"])
        when "present" then @runtime.present(args.fetch("name"), args.fetch("id"))
        when "stream" then stream(args.fetch("name"))
        when "write_raw"
          store.write([MessageData.new(type: args.fetch("type"), data: args["data"] || {},
                                       metadata: args["metadata"] || {})], args.fetch("stream"))
          nil
        when "compare_entity" then compare_entity(args.fetch("id"))
        when "causation" then causation(args.fetch("stream"), args.fetch("position"))
        when "contract" then contract
        when "run_host" then run_host(args)
        when "rewind" then host_of(args).rewind(args.fetch("name")) && nil
        when "shared_position" then shared_position(args.fetch("stream"), args.fetch("message"))
        when "view" then @runtime.view_named(args.fetch("name")).read(args.fetch("id"))
        when "rebuild_view" then { "applied" => @runtime.rebuild_view(args.fetch("name")) }
        when "clock" then @runtime.tick(args.fetch("name"), Time.iso8601(args.fetch("at"))).transform_keys(&:to_s)
        when "cloud_event" then cloud_event(args)
        when "streams" then inspector.streams(args.fetch("category"))
        when "read" then inspector.read(args.fetch("name"), position: args["position"], limit: args["limit"] || 100)
        when "replay" then inspector.replay(args.fetch("stream"))
        when "drop_snapshots" then { "dropped" => inspector.drop_snapshots(args.fetch("category"), args["id"]) }
        else raise Failure, "The runtime suite has no operation #{operation}"
        end
      end

      def send_command(args)
        interfere = args["interfere"].to_i
        if interfere.positive?
          remaining = interfere
          @runtime.before_entity_write = lambda do |stream|
            next unless remaining.positive?

            remaining -= 1
            store.write([MessageData.new(type: "ledger.test.interference", data: {})], stream)
          end
        end
        result = begin
          metadata = args["time"] ? { "commandTime" => Message.format_time(args["time"]) } : {}
          @runtime.send_command(args.fetch("type"), data: args["data"] || {}, id: args["id"], mode: args["mode"],
                                                    metadata: metadata)
        rescue Failure
          raise
        rescue StandardError => e
          return { "status" => "error", "error" => e.message }
        end
        result_hash(result)
      ensure
        @runtime.before_entity_write = nil
      end

      def result_hash(result)
        { "status" => result.status.to_s, "events" => result.events.map(&:type), "reason" => result.reason,
          "replayed" => result.replayed, "attempts" => result.attempts }
      end

      def consume(category)
        consumer = Consumer.new(message_store: store, category: category, name: "conformance")
        counts = consumer.run_once { |message| @runtime.consume_command(message) }
        { "handled" => counts[:handled], "skipped" => counts[:skipped], "unfinished" => counts[:unfinished] }
      end

      def new_store(category = nil)
        return Store.new(message_store: store, projection: projection, category: "account") if category.nil?

        Store.new(message_store: store, projection: @runtime.store_for(category).projection, category: category)
      end

      def entity(id, category: nil, schema_version: nil)
        entity, version, info = new_store(category).fetch(id, use_cache: false, schema_version: schema_version)
        entity.to_data.merge("version" => version, "snapshot_used" => info.snapshot_used)
      end

      def compare_entity(id)
        with_snapshots, _version, info = new_store.fetch(id, use_cache: false)
        full, = new_store.fetch(id, use_cache: false, snapshots: false)
        equal = with_snapshots.to_data == full.to_data && with_snapshots.command_position == full.command_position
        { "equal" => equal, "snapshot_used" => info.snapshot_used }
      end

      def stream(name)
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

      def causation(stream, position)
        store.read_stream(stream, position: position, batch_size: 1).first&.metadata || {}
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
      def shared_position(stream, id)
        message = store.message_by_id(id) || raise(Failure, "No message has the ID #{id}")
        store.write([MessageData.new(type: Consumer::POSITION_TYPE, data: { "position" => message.global_position })],
                    stream)
        nil
      end

      # Runs the consumers of a host until a run reads no message. A member that the group does not
      # have gives an error.
      def run_host(args)
        host = begin
          host_of(args)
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

      def cloud_event(args)
        message = store.read_stream(args.fetch("stream"), position: args.fetch("position"), batch_size: 1).first
        CloudEvents.from(message, source: args.fetch("source"))
      end

      # The contract lists are compared as sets: the runner sorts both sides.
      def contract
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
