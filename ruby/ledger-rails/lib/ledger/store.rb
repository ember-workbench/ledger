# frozen_string_literal: true

module Ledger
  # Reads entities. It starts from its cache, or from the last snapshot, and applies the events
  # after it. It writes a snapshot after the interval of the entity class.
  class Store
    SNAPSHOT_TYPE = "ledger.snapshot"

    Info = Struct.new(:version, :snapshot_used, :snapshot_version, keyword_init: true)

    attr_reader :category, :projection, :message_store, :cache, :batch_size

    def initialize(message_store:, projection:, category:, cache: Cache.new, snapshots: true, batch_size: 1000)
      @message_store = message_store
      @projection = projection
      @category = Casing.camelize(category)
      @cache = cache
      @snapshots = snapshots
      @batch_size = batch_size
    end

    def entity_class = projection.entity

    def stream_name(id) = StreamName.build(category, id)

    # Gives the entity, its version (nil when the stream has no messages) and an Info.
    # `schema_version` reads as if the entity class had that schema version (for tests).
    #
    # A cached entity is used only when the stream still has its last message, at its version.
    # A transaction that rolled back, or a store that was cleared, makes the entry stale. The
    # store then reads the entity again.
    def fetch(id, use_cache: true, snapshots: @snapshots, schema_version: nil)
      schema_version ||= entity_class.schema_version
      state = (from_cache(id) if use_cache) || from_store(id, snapshots, schema_version)
      entity, version, snapshot_version, snapshot_used, last_id = state
      snapshots &&= schema_version == entity_class.schema_version

      if snapshots && snapshot_due?(version, snapshot_version)
        write_snapshot(id, entity, version)
        snapshot_version = version
      end
      cache.put(stream_name(id), entity, version, snapshot_version, last_id) if use_cache && !version.nil?

      [entity, version, Info.new(version: version, snapshot_used: snapshot_used, snapshot_version: snapshot_version)]
    end

    # The entity after each message of the stream, with no cache and no snapshot: a list of
    # [message data, entity] pairs. The inspector uses it.
    def replay(id)
      entity = entity_class.new
      pairs = []
      each_batch(id, 0) do |batch|
        batch.each { |message_data| pairs << [message_data, copy_after(entity, id, message_data)] }
      end
      pairs
    end

    private

    def copy_after(entity, id, message_data)
      apply_messages(entity, id, [message_data], nil, nil)
      entity.copy
    end

    # Gives [entity, version, snapshot version, snapshot used, last ID], or nil when the cache has
    # no entry. A stale entry goes out of the cache.
    def from_cache(id)
      entry = cache.get(stream_name(id))
      return nil unless entry

      state = from_entry(entry, id)
      cache.delete(stream_name(id)) unless state
      state
    end

    # The state after the entry of the cache, or nil when the entry is stale.
    def from_entry(entry, id)
      batch = message_store.read_stream(stream_name(id), position: entry.version, batch_size: batch_size)
      return nil unless batch.first && batch.first.id == entry.last_id

      version, last_id = apply_messages(entry.entity, id, batch.drop(1), entry.version, entry.last_id)
      version, last_id = apply_stream(entry.entity, id, version, last_id) if batch.size == batch_size
      [entry.entity, version, entry.snapshot_version, false, last_id]
    end

    def from_store(id, snapshots, schema_version)
      snapshot = snapshots ? read_snapshot(id, schema_version) : nil
      entity, snapshot_version = snapshot || [entity_class.new, nil]
      version, last_id = apply_stream(entity, id, snapshot_version, nil)
      # After a snapshot with no newer events, the last message is the one at the snapshot version.
      last_id ||= message_store.read_stream(stream_name(id), position: version, batch_size: 1).first&.id if snapshot
      [entity, version, snapshot_version, !snapshot.nil?, last_id]
    end

    # Applies the messages after `version`. Gives the version and the ID of the last message.
    def apply_stream(entity, id, version, last_id)
      last = [version, last_id]
      each_batch(id, version.nil? ? 0 : version + 1) { |batch| last = apply_messages(entity, id, batch, *last) }
      last
    end

    # Gives each batch of the stream to the block, from a position to the end.
    def each_batch(id, position)
      loop do
        batch = message_store.read_stream(stream_name(id), position: position, batch_size: batch_size)
        yield batch
        break if batch.size < batch_size

        position = batch.last.position + 1
      end
    end

    def apply_messages(entity, id, messages, version, last_id)
      command_stream = StreamName.command_stream(category, id)
      messages.each do |message_data|
        projection.new(entity).call(message_data)
        track_command_position(entity, message_data, command_stream)
        version = message_data.position
        last_id = message_data.id
      end
      [version, last_id]
    end

    def track_command_position(entity, message_data, command_stream)
      metadata = message_data.metadata
      return unless metadata["causationMessageStreamName"] == command_stream

      position = metadata["causationMessagePosition"]
      return unless position && position.to_i > entity.command_position

      entity.command_position = position.to_i
    end

    def snapshot_due?(version, snapshot_version)
      interval = entity_class.snapshot_interval
      interval && !version.nil? && version - (snapshot_version || -1) >= interval
    end

    def read_snapshot(id, schema_version)
      message = message_store.last_message(StreamName.snapshot_stream(category, id))
      return nil unless message && message.type == SNAPSHOT_TYPE
      return nil unless message.schema_version == schema_version

      entity = entity_class.from_data(message.data["entity"])
      entity.command_position = message.data["commandPosition"].to_i
      [entity, message.data["version"].to_i]
    end

    def write_snapshot(id, entity, version)
      data = { "entity" => entity.to_data, "version" => version, "commandPosition" => entity.command_position }
      metadata = { "schemaVersion" => entity_class.schema_version }
      message_store.write([MessageData.new(type: SNAPSHOT_TYPE, data: data, metadata: metadata)],
                          StreamName.snapshot_stream(category, id))
    rescue Error => e
      warn "[ledger] the snapshot of #{stream_name(id)} was not written: #{e.message}"
    end
  end
end
