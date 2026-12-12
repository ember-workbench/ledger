# frozen_string_literal: true

module Ledger
  # The entities that a process has read, by stream name, with their versions and the ID of the
  # last message. It keeps a copy, and gives a copy, so a handler cannot change a cached entity.
  # The oldest entries go first when it is full.
  class Cache
    Entry = Struct.new(:entity, :version, :snapshot_version, :last_id, keyword_init: true)

    def initialize(limit: 10_000)
      @limit = limit
      @entries = {}
      @lock = Mutex.new
    end

    def get(stream_name)
      @lock.synchronize do
        entry = @entries.delete(stream_name)
        return nil unless entry

        @entries[stream_name] = entry
        Entry.new(entity: entry.entity.copy, version: entry.version, snapshot_version: entry.snapshot_version,
                  last_id: entry.last_id)
      end
    end

    def put(stream_name, entity, version, snapshot_version, last_id)
      @lock.synchronize do
        @entries.delete(stream_name)
        @entries[stream_name] = Entry.new(entity: entity.copy, version: version, snapshot_version: snapshot_version,
                                          last_id: last_id)
        @entries.shift while @entries.size > @limit
      end
    end

    def delete(stream_name) = @lock.synchronize { @entries.delete(stream_name) }

    def clear = @lock.synchronize { @entries.clear }
  end
end
