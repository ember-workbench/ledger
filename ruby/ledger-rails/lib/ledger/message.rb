# frozen_string_literal: true

module Ledger
  # The base of commands and events. A message has typed attributes (its data), metadata, and
  # after a read, the fields of its stored form.
  class Message
    include Attributes

    attr_writer :metadata
    attr_accessor :id, :stream_name, :position, :global_position, :time

    class << self
      # The explicit type name of the message. Class names differ between languages, and a
      # minifier changes them, so each message class declares its type.
      def type(name = nil)
        if name
          @type = name.to_s
          Ledger.registry.register(@type, self)
        end
        @type || raise(ConfigurationError, "#{self.name} has no type. Declare it with `type \"Name\"`.")
      end

      def type? = !@type.nil?

      def schema_version(value = nil)
        @schema_version = Integer(value) if value
        @schema_version || 1
      end

      # Changes data of schema version `from` to the next version when a store reads it.
      #
      #   upcast(from: 1) { |data| data.merge("amount" => data.delete("value")) }
      def upcast(from:, &block)
        upcasters[Integer(from)] = block
      end

      def upcasters = @upcasters ||= {}

      # Builds a message from its stored form, with the upcasters of the older schema versions.
      def build(message_data)
        data = (message_data.data || {}).dup
        version = message_data.schema_version
        while version < schema_version
          upcaster = upcasters[version]
          data = upcaster.call(data.dup) if upcaster
          version += 1
        end
        message = from_data(data)
        message.id = message_data.id
        message.stream_name = message_data.stream_name
        message.position = message_data.position
        message.global_position = message_data.global_position
        message.time = message_data.time
        message.metadata = (message_data.metadata || {}).dup
        message
      end

      # A new message that follows another (Eventide's `follow`): it copies the attributes that
      # have the same name, and the causation, correlation, reply and user metadata.
      def follow(preceding, **values)
        message = new
        attributes.each_key do |name|
          next unless preceding.class.attributes.key?(name)

          message.public_send("#{name}=", preceding.public_send(name))
        end
        values.each { |name, value| message.public_send("#{name}=", value) }
        message.metadata = Message.follow_metadata(preceding)
        message
      end
    end

    def self.follow_metadata(preceding)
      source = preceding.metadata
      metadata = {
        "causationMessageId" => preceding.id,
        "causationMessageStreamName" => preceding.stream_name,
        "causationMessagePosition" => preceding.position,
        "causationMessageGlobalPosition" => preceding.global_position
      }
      %w[correlationStreamName replyStreamName userId].each do |key|
        metadata[key] = source[key] if source.key?(key)
      end
      metadata.compact
    end

    def metadata = @metadata ||= {}

    def type = self.class.type

    # The stored form, ready to write.
    def to_message_data
      metadata = self.metadata.dup
      metadata["schemaVersion"] = self.class.schema_version if self.class.schema_version != 1
      MessageData.new(id: id || SecureRandom.uuid, type: type, data: to_data, metadata: metadata)
    end
  end

  # An event: a change that occurred. The name is in the past tense.
  class Event < Message
  end

  # A command: a request for a change. A handler can reject it.
  #
  #   class Deposit < Ledger::Command
  #     type "account.deposit"
  #     category :account
  #     id_field :account_id
  #     reserve :deposit_reference, field: :deposit_id, rejection: DepositRejected
  #     rejects DepositRejected, reasons: %i[not_open duplicate_reference]
  #
  #     attribute :account_id, :string, required: true
  #     attribute :deposit_id, :string, required: true
  #     attribute :amount, :integer, required: true
  #   end
  class Command < Message
    Reservation = Struct.new(:category, :field, :rejection, :reason, keyword_init: true)

    class << self
      # The category of the entity stream. A symbol in snake_case becomes camelCase.
      def category(name = nil)
        @category = Casing.camelize(name) if name
        @category || (superclass.respond_to?(:category) ? superclass.category : nil)
      end

      # The attribute that has the ID of the entity.
      def id_field(name = nil)
        @id_field = name.to_sym if name
        @id_field || (superclass.respond_to?(:id_field) ? superclass.id_field : nil)
      end

      # :direct (the default) or :async.
      def mode(value = nil)
        if value
          raise ConfigurationError, "The mode is :direct or :async" unless %i[direct async].include?(value.to_sym)

          @mode = value.to_sym
        end
        @mode || :direct
      end

      # A business key: a second command with the same value of `field` is rejected with the
      # event `rejection`, with the reason `reason` (idempotence check 3).
      def reserve(category, field:, rejection:, reason: :duplicate_reference)
        @reservation = Reservation.new(category: Casing.camelize(category), field: field.to_sym,
                                       rejection: rejection, reason: reason.to_s)
        rejects(rejection, reasons: [reason])
      end

      def reservation = @reservation

      # Declares a rejection event and its reasons, for the contract.
      def rejects(event_class, reasons:)
        entry = rejections.find { |item| item[:event] == event_class }
        entry ||= (rejections << { event: event_class, reasons: [] }).last
        entry[:reasons] |= reasons.map(&:to_s)
      end

      def rejections = @rejections ||= []
    end

    def entity_id
      field = self.class.id_field || raise(ConfigurationError, "#{self.class.name} has no id_field")
      public_send(field)
    end
  end
end
