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
    def fetch(id, use_cache: true, snapshots: @snapshots, schema_version: nil)
      stream = stream_name(id)
      schema_version ||= entity_class.schema_version
      entry = use_cache ? cache.get(stream) : nil
      snapshot_used = false

      if entry
        entity = entry.entity
        version = entry.version
        snapshot_version = entry.snapshot_version
      else
        entity = entity_class.new
        version = nil
        snapshot_version = nil
        if snapshots && (snapshot = read_snapshot(id, schema_version))
          entity, version = snapshot
          snapshot_version = version
          snapshot_used = true
        end
      end

      version = apply_stream(entity, id, version)

      if snapshots && schema_version == entity_class.schema_version && snapshot_due?(version, snapshot_version)
        write_snapshot(id, entity, version)
        snapshot_version = version
      end
      cache.put(stream, entity, version, snapshot_version) if use_cache && !version.nil?

      [entity, version, Info.new(version: version, snapshot_used: snapshot_used, snapshot_version: snapshot_version)]
    end

    private

    def apply_stream(entity, id, version)
      stream = stream_name(id)
      command_stream = StreamName.command_stream(category, id)
      position = version.nil? ? 0 : version + 1
      loop do
        batch = message_store.read_stream(stream, position: position, batch_size: batch_size)
        batch.each do |message_data|
          projection.new(entity).call(message_data)
          track_command_position(entity, message_data, command_stream)
          version = message_data.position
        end
        break if batch.size < batch_size

        position = version + 1
      end
      version
    end

    def track_command_position(entity, message_data, command_stream)
      metadata = message_data.metadata
      return unless metadata["causationMessageStreamName"] == command_stream

      position = metadata["causationMessagePosition"]
      entity.command_position = position.to_i if position && position.to_i > entity.command_position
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
