# frozen_string_literal: true

require "active_record"

module Ledger
  module Stores
    # A message store in one SQL table, through Active Record. It runs on PostgreSQL, MySQL and
    # SQLite. The table is in docs/sql-table.md. Each server package uses the same table.
    #
    #   store = Ledger::Stores::ActiveRecord.new
    #   store = Ledger::Stores::ActiveRecord.new(base_class: EventsRecord, table_name: "ledger_messages")
    #
    # A write locks the category of its stream until its transaction ends, as Message DB does. A
    # consumer reads a category in the order of the global position, so a write that commits late
    # must not get a global position before a write that a consumer read. The lock prevents this.
    #
    #   PostgreSQL  pg_advisory_xact_lock on the hash_64 of the category.
    #   MySQL       A row lock on the category in the table `<table>_locks`.
    #   SQLite      The database has one writer at a time (BEGIN IMMEDIATE).
    class ActiveRecord
      COLUMNS = %w[global_position message_id stream_name position type data metadata time].freeze

      # The table of messages.
      module Schema
        module_function

        # Creates the tables and their indexes. `connection` can also be a migration. The lock
        # table is used on MySQL only.
        def create(connection, table_name: "ledger_messages")
          create_messages(connection, table_name)
          add_indexes(connection, table_name)
          connection.create_table("#{table_name}_locks", id: false) do |t|
            t.string :category, null: false, primary_key: true
          end
        end

        def drop(connection, table_name: "ledger_messages")
          connection.drop_table(table_name, if_exists: true)
          connection.drop_table("#{table_name}_locks", if_exists: true)
        end

        def create_messages(connection, table_name)
          connection.create_table(table_name, primary_key: :global_position) do |t|
            t.string :message_id, null: false, limit: 64
            t.string :stream_name, null: false
            t.string :category, null: false
            t.bigint :position, null: false
            t.string :type, null: false
            t.json :data, null: false
            t.json :metadata, null: false
            t.datetime :time, null: false, precision: 6
            t.bigint :group_hash, null: false
            t.string :correlation
            t.string :causation_id, limit: 64
          end
        end

        def add_indexes(connection, table_name)
          connection.add_index table_name, :message_id, unique: true, name: "#{table_name}_message_id"
          connection.add_index table_name, %i[stream_name position], unique: true,
                                                                    name: "#{table_name}_stream_position"
          connection.add_index table_name, %i[category global_position], name: "#{table_name}_category"
          connection.add_index table_name, :causation_id, name: "#{table_name}_causation_id"
        end
        private_class_method :create_messages, :add_indexes
      end

      attr_reader :model, :table_name

      def initialize(base_class: ::ActiveRecord::Base, table_name: "ledger_messages")
        @table_name = table_name
        @model = self.class.model_for(base_class, table_name)
      end

      # One model class for each base class and table.
      def self.model_for(base_class, table_name)
        @models ||= {}
        @models[[base_class, table_name]] ||= Class.new(base_class) do
          self.table_name = table_name
          self.primary_key = "global_position"
          self.inheritance_column = nil
          # MariaDB has no JSON type of its own: Active Record sees a text column. This is the
          # type itself, not its name: Active Record needs a connection to find a name.
          attribute :data, ::ActiveRecord::Type::Json.new
          attribute :metadata, ::ActiveRecord::Type::Json.new
          define_singleton_method(:name) { "Ledger::StoredMessage" }
        end
      end

      def capabilities = %i[transaction consumer_groups]

      # In a transaction that is open, the block is a savepoint: when it fails, its writes are dropped.
      def transaction(&) = model.transaction(requires_new: true, &)

      def write(messages, stream_name, expected_version: nil)
        messages = Array(messages)
        model.transaction(requires_new: true) do
          lock_category(StreamName.category(stream_name))
          current = model.where(stream_name: stream_name).maximum(:position)
          check_expected_version(expected_version, current, stream_name)
          check_message_ids(messages.map(&:id))
          version = current.nil? ? -1 : current
          rows = new_rows(messages, stream_name, version + 1)
          model.insert_all!(rows) unless rows.empty?
          version + rows.size
        end
      rescue ::ActiveRecord::RecordNotUnique => e
        raise DuplicateMessageIdError, e.message if e.message.include?("message_id")

        raise ExpectedVersionError, "A write to #{stream_name} had a version conflict"
      end

      def read_stream(stream_name, position: 0, batch_size: 1000)
        rows(model.where(stream_name: stream_name).where(position: position..).order(:position).limit(batch_size))
      end

      # skillsaw-exempt CQ-PARAM: the reads of each store adapter have the same keywords.
      def read_category(category, position: 1, batch_size: 1000, correlation: nil, consumer_group_member: nil,
                        consumer_group_size: nil)
        scope = model.where(category: category).where(global_position: position..)
        scope = scope.where(correlation: correlation) if correlation
        if consumer_group_size
          # Integers in the SQL, not binds: MySQL computes `%` with a string operand in floating
          # point, which is not exact for 64-bit hashes.
          size = Integer(consumer_group_size)
          member = Integer(consumer_group_member)
          scope = scope.where("(ABS(group_hash) % #{size}) = #{member}")
        end
        rows(scope.order(:global_position).limit(batch_size))
      end

      def last_message(stream_name)
        rows(model.where(stream_name: stream_name).order(position: :desc).limit(1)).first
      end

      def stream_version(stream_name) = model.where(stream_name: stream_name).maximum(:position)

      def message_by_id(id) = rows(model.where(message_id: id).limit(1)).first

      def read_by_causation(id) = rows(model.where(causation_id: id).order(:global_position))

      # Removes each message. For tests.
      def clear! = model.delete_all

      private

      def lock_category(category)
        model.with_connection do |connection|
          case connection.adapter_name
          when /postg/i
            connection.execute("SELECT pg_advisory_xact_lock(#{StreamName.group_hash(category)})")
          when /mysql|trilogy/i
            # The upsert takes an exclusive lock on the row of the category. InnoDB keeps it until
            # the transaction ends.
            locks = connection.quote_table_name("#{table_name}_locks")
            connection.execute("INSERT INTO #{locks} (category) VALUES (#{connection.quote(category)}) " \
                               "ON DUPLICATE KEY UPDATE category = category")
          end
        end
      end

      def check_expected_version(expected_version, current, stream_name)
        return if expected_version.nil?

        expected = expected_version == -1 ? nil : expected_version
        return if expected == current

        raise ExpectedVersionError,
              "The version of #{stream_name} is #{current.inspect}, not #{expected_version}"
      end

      def check_message_ids(ids)
        return if ids.uniq.size == ids.size && !model.where(message_id: ids).exists?

        raise DuplicateMessageIdError, "A message ID is already in the message store"
      end

      # The rows of new messages of one stream. The first one gets the position `first`.
      def new_rows(messages, stream_name, first)
        shared = { "stream_name" => stream_name, "category" => StreamName.category(stream_name),
                   "time" => Time.now.utc, "group_hash" => StreamName.group_hash(StreamName.cardinal_id(stream_name)) }
        messages.each_with_index.map { |message, index| shared.merge(new_row(message), "position" => first + index) }
      end

      def new_row(message)
        metadata = message.metadata || {}
        correlation = metadata["correlationStreamName"]
        { "message_id" => message.id, "type" => message.type, "data" => message.data || {}, "metadata" => metadata,
          "correlation" => correlation && StreamName.category(correlation),
          "causation_id" => metadata["causationMessageId"] }
      end

      def rows(scope)
        scope.pluck(*COLUMNS).map do |global_position, id, stream_name, position, type, data, metadata, time|
          MessageData.new(id: id, type: type, stream_name: stream_name, position: position,
                          global_position: global_position, data: data, metadata: metadata, time: time&.utc)
        end
      end
    end
  end
end
