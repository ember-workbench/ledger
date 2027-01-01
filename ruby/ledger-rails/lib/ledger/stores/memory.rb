# frozen_string_literal: true

module Ledger
  module Stores
    # A message store in memory. For tests and demos. It keeps the stored form through JSON, as a
    # database does.
    class Memory
      def initialize
        @monitor = Monitor.new
        clear!
      end

      def capabilities = %i[transaction consumer_groups]

      # Runs the block in a transaction. The writes of the block are not visible to other threads
      # until the block ends. Then they commit together, or none of them commits. A block in a
      # block is a savepoint: when it fails, only its writes are dropped.
      def transaction(&)
        staged = Thread.current[transaction_key]
        return savepoint(staged, &) if staged

        begin
          Thread.current[transaction_key] = []
          result = yield
          commit(Thread.current[transaction_key])
          result
        ensure
          Thread.current[transaction_key] = nil
        end
      end

      def write(messages, stream_name, expected_version: nil)
        write = [Array(messages), stream_name, expected_version]
        staged = Thread.current[transaction_key]
        if staged
          position = @monitor.synchronize { check_writes(staged + [write]).fetch(stream_name) }
          staged << write
          return position
        end

        commit([write]).fetch(stream_name)
      end

      def read_stream(stream_name, position: 0, batch_size: 1000)
        @monitor.synchronize do
          found = @streams.fetch(stream_name, []).select { |message| message.position >= position }
          found.first(batch_size).map { |message| copy(message) }
        end
      end

      # skillsaw-exempt CQ-PARAM: the reads of each store adapter have the same keywords.
      def read_category(category, position: 1, batch_size: 1000, correlation: nil, consumer_group_member: nil,
                        consumer_group_size: nil)
        @monitor.synchronize do
          selected = @all.select do |message|
            message.global_position >= position && message.category == category &&
              (correlation.nil? || StreamName.category(message.metadata["correlationStreamName"]) == correlation) &&
              (consumer_group_size.nil? ||
                StreamName.group_member(message.stream_name, consumer_group_size) == consumer_group_member)
          end
          selected.first(batch_size).map { |message| copy(message) }
        end
      end

      def last_message(stream_name)
        @monitor.synchronize { copy(@streams.fetch(stream_name, []).last) }
      end

      def stream_version(stream_name)
        @monitor.synchronize { @streams.fetch(stream_name, []).last&.position }
      end

      def message_by_id(id)
        @monitor.synchronize { copy(@by_id[id]) }
      end

      def read_by_causation(id)
        @monitor.synchronize { @all.select { |message| message.causation_id == id }.map { |message| copy(message) } }
      end

      # Removes each message. For tests.
      def clear!
        @monitor.synchronize do
          @streams = {}
          @all = []
          @by_id = {}
          @global_position = 0
        end
      end

      private

      def savepoint(staged)
        count = staged.size
        yield
      # An error of each class drops the writes, also one that is not a StandardError. A block that
      # stops early with `break` or `throw` keeps its writes.
      rescue Exception # rubocop:disable Lint/RescueException
        staged.slice!(count..)
        raise
      end

      def transaction_key = :"ledger_memory_transaction_#{object_id}"

      # Checks each write against the committed messages and the writes before it. Gives the last
      # position of each stream.
      def check_writes(writes)
        versions = {}
        ids = {}
        writes.each do |messages, stream_name, expected_version|
          current = versions.fetch(stream_name) { @streams.fetch(stream_name, []).last&.position }
          check_expected_version(expected_version, current, stream_name)
          messages.each do |message|
            if ids.key?(message.id) || @by_id.key?(message.id)
              raise DuplicateMessageIdError, "The message ID #{message.id} is already in the message store"
            end

            ids[message.id] = true
          end
          versions[stream_name] = (current || -1) + messages.size
        end
        versions
      end

      def commit(writes)
        @monitor.synchronize do
          versions = check_writes(writes)
          time = Time.now.utc
          writes.each do |messages, stream_name, _expected_version|
            @streams[stream_name] ||= []
            messages.each { |message| append(message, stream_name, time) }
          end
          versions
        end
      end

      def append(message, stream_name, time)
        stream = @streams[stream_name]
        @global_position += 1
        stored = MessageData.new(id: message.id, type: message.type, stream_name: stream_name,
                                 position: stream.size, global_position: @global_position,
                                 data: json_copy(message.data), metadata: json_copy(message.metadata), time: time)
        stream << stored
        @all << stored
        @by_id[stored.id] = stored
      end

      def check_expected_version(expected_version, current, stream_name)
        return if expected_version.nil?

        expected = expected_version == -1 ? nil : expected_version
        return if expected == current

        raise ExpectedVersionError,
              "The version of #{stream_name} is #{current.inspect}, not #{expected_version}"
      end

      # The reader can change the message: the stored form does not change.
      def copy(message)
        return nil if message.nil?

        copied = message.dup
        copied.data = json_copy(message.data)
        copied.metadata = json_copy(message.metadata)
        copied
      end

      def json_copy(value) = JSON.parse(JSON.generate(value || {}))
    end
  end
end
