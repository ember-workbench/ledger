# frozen_string_literal: true

module Ledger
  # Reads the message store for people: the CLI and the inspect endpoint use it. Each method
  # gives the wire form, with positions and versions as strings.
  #
  #   inspector = Ledger::Inspector.new(runtime)
  #   inspector.streams("account")        # [{ "streamName" => "account-1", "version" => "3", ... }]
  #   inspector.read("account-1")         # the messages of a stream
  #   inspector.replay("account-1")       # the entity after each message
  #   inspector.drop_snapshots("account") # the store does not use the snapshots after this
  #
  # `streams` and a read of a category read the whole category. Use them on a test database, or
  # with a category that is not large.
  class Inspector
    DROPPED_TYPE = "ledger.snapshot_dropped"

    def initialize(runtime, batch_size: 1000)
      @runtime = runtime
      @batch_size = batch_size
    end

    # The streams of a category, in the order of their first message.
    def streams(category)
      found = {}
      each_in_category(category) { |message_data| found[message_data.stream_name] = message_data }
      found.values.map do |last|
        { "streamName" => last.stream_name, "version" => last.position.to_s, "type" => last.type,
          "time" => format_time(last.time) }
      end
    end

    # The messages of a stream from a position, or of a category from a global position when the
    # name has no "-".
    def read(name, position: nil, limit: 100)
      messages = if name.include?("-")
                   message_store.read_stream(name, position: position || 0, batch_size: limit)
                 else
                   message_store.read_category(name, position: position || 1, batch_size: limit)
                 end
      messages.map { |message_data| self.class.message(message_data) }
    end

    # The entity of an entity stream after each message, with no cache and no snapshot.
    def replay(stream_name)
      category = StreamName.category(stream_name)
      store = @runtime.store_for(category)
      store.replay(StreamName.id(stream_name)).map do |message_data, entity|
        { "position" => message_data.position.to_s, "type" => message_data.type, "entity" => entity.to_data }
      end
    end

    # Writes a ledger.snapshot_dropped message to each snapshot stream of the category, or of one
    # entity, that ends with a snapshot. The store then reads the full stream, and writes a new
    # snapshot. Gives the count of the streams.
    def drop_snapshots(category, id = nil)
      category = Casing.camelize(category)
      stream_names = if id
                       [StreamName.snapshot_stream(category, id)]
                     else
                       snapshot_category = StreamName.category(StreamName.snapshot_stream(category, "id"))
                       streams(snapshot_category).map { |row| row["streamName"] }
                     end
      stream_names.count do |stream_name|
        last = message_store.last_message(stream_name)
        next false unless last&.type == Store::SNAPSHOT_TYPE

        message_store.write([MessageData.new(type: DROPPED_TYPE, data: { "version" => last.data["version"] })],
                            stream_name)
        true
      end
    end

    # The wire form of one message.
    def self.message(message_data)
      {
        "id" => message_data.id,
        "type" => message_data.type,
        "streamName" => message_data.stream_name,
        "position" => message_data.position&.to_s,
        "globalPosition" => message_data.global_position&.to_s,
        "time" => format_time(message_data.time),
        "data" => message_data.data,
        "metadata" => message_data.metadata
      }
    end

    def self.format_time(time)
      return nil if time.nil?

      (time.is_a?(String) ? Time.iso8601(time) : time).utc.iso8601(6)
    end

    private

    def message_store = @runtime.message_store

    def format_time(time) = self.class.format_time(time)

    def each_in_category(category, &)
      position = 1
      loop do
        batch = message_store.read_category(category, position: position, batch_size: @batch_size)
        batch.each(&)
        break if batch.size < @batch_size

        position = batch.last.global_position + 1
      end
    end
  end
end
