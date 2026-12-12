# frozen_string_literal: true

module Ledger
  # Sends commands, handles them, and gives their results.
  #
  # Each command goes through four idempotence checks. A handler cannot turn them off:
  #
  # 1. The message ID. The store refuses a second command with the same ID. The runtime gives
  #    the result of the first command.
  # 2. The command position. Each handled command writes a `ledger.handled` marker with the
  #    events, and the entity keeps the position of its last handled command. A command at or
  #    before that position does not run again. Commands of one entity run in the order of their
  #    command stream: a direct command first handles the earlier commands of its entity.
  # 3. Reservation streams. A command with a business key writes `<category>-<key>` with expected
  #    version -1. A second command with the same key is rejected.
  # 4. The expected version. The events of a command are written with the version of the entity
  #    that the handler read. On a conflict, the handler runs again, up to `max_attempts` times.
  class Runtime
    HANDLED_TYPE = "ledger.handled"
    RESERVED_TYPE = "ledger.reserved"
    INTERNAL_TYPES = [HANDLED_TYPE, RESERVED_TYPE, Store::SNAPSHOT_TYPE].freeze

    attr_reader :message_store, :publisher, :clock, :max_attempts, :cache, :handlers, :presenters

    # A test hook: it gets the stream name before each write of the events of a command.
    attr_accessor :before_entity_write

    def initialize(message_store:, handlers:, presenters: [], publisher: Publisher::Null.new,
                   clock: -> { Time.now.utc }, max_attempts: 3, cache: Cache.new, snapshots: true)
      @message_store = message_store
      @handlers = handlers
      @presenters = presenters.to_h { |presenter| [presenter.name, presenter] }
      @publisher = publisher
      @clock = clock
      @max_attempts = max_attempts
      @cache = cache
      @snapshots = snapshots
      @commands = {}
      @stores = {}
      handlers.each do |handler_class|
        handler_class.handlers.each do |type, (command_class, _block)|
          @commands[type] = [handler_class, command_class]
        end
      end
    end

    def command_classes = @commands.values.map(&:last)

    def command_class(type) = command_entry(type).last

    def store_for(category)
      category = Casing.camelize(category)
      @stores[category] ||= begin
        handler_class = handlers.find { |handler| handler.category == category } ||
                        raise(ConfigurationError, "No handler has the category #{category}")
        Store.new(message_store: message_store, projection: handler_class.projection, category: category,
                  cache: cache, snapshots: @snapshots)
      end
    end

    # Sends a command: a Ledger::Command, or a type and its data in the stored form.
    #
    #   runtime.send_command(Deposit.new(account_id: "1", deposit_id: "d", amount: 5))
    #   runtime.send_command("account.deposit", data: { "accountId" => "1", ... }, id: client_id)
    #
    # `id` is the message ID: give the idempotency key of the client. `mode` overrides the mode
    # of the command class.
    def send_command(command, data: nil, id: nil, mode: nil, metadata: {})
      command = command_class(command).from_data(data || {}) if command.is_a?(String)
      _handler_class, command_class = command_entry(command.type)
      mode = (mode || command_class.mode).to_sym

      message_data = command.to_message_data
      message_data.id = id if id
      message_data.metadata.merge!(metadata.transform_keys(&:to_s))
      stream = StreamName.command_stream(command_class.category, command.entity_id)

      begin
        message_store.write([message_data], stream)
      rescue DuplicateMessageIdError
        return result(message_data.id).with(replayed: true)
      end

      written = message_store.message_by_id(message_data.id)
      return Result.new(command_id: written.id, status: :pending) if mode == :async

      outcome, attempts = handle_through(written)
      final = result(written.id).with(attempts: attempts)
      outcome == :unfinished ? final.with(status: :unfinished) : final
    end

    # The result of a command, from the message store.
    def result(command_id)
      command_data = message_store.message_by_id(command_id)
      return Result.new(command_id: command_id, status: :not_found) unless command_data

      entity_stream = entity_stream_of(command_data)
      caused = message_store.read_by_causation(command_id).select { |message| message.stream_name == entity_stream }
      handled = caused.find { |message| message.type == HANDLED_TYPE }
      return Result.new(command_id: command_id, status: :pending) unless handled

      Result.new(command_id: command_id, status: handled.data["status"].to_sym, reason: handled.data["reason"],
                 events: caused.reject { |message| INTERNAL_TYPES.include?(message.type) })
    end

    # Handles a command that a consumer read from a command stream. Gives :handled, :skipped
    # (check 2: it was handled before), :ignored (not a command of this runtime) or :unfinished.
    def consume_command(command_data)
      return :ignored unless @commands.key?(command_data.type)

      entity, = store_for(StreamName.entity_category(command_data.category)).fetch(StreamName.id(command_data.stream_name))
      return :skipped if entity.command_position >= command_data.position

      outcome, = handle_through(command_data)
      outcome == :done ? :handled : :unfinished
    end

    # Runs a presenter on an entity.
    def present(name, id)
      presenter = presenters.fetch(name.to_s) { raise ConfigurationError, "No presenter is named #{name}" }
      entity, = store_for(presenter.category).fetch(id)
      presenter.call(entity, clock.call)
    end

    private

    def command_entry(type)
      @commands.fetch(type) { raise UnknownMessageType, "No handler handles the command #{type}" }
    end

    def entity_stream_of(command_data)
      StreamName.build(StreamName.entity_category(command_data.category), StreamName.id(command_data.stream_name))
    end

    # Handles the commands of one entity in order, up to and including `command_data` (check 2).
    # Gives [:done or :unfinished, the number of attempts].
    def handle_through(command_data)
      category = StreamName.entity_category(command_data.category)
      entity_id = StreamName.id(command_data.stream_name)
      store = store_for(category)
      attempts = 0
      conflicts = 0

      loop do
        entity, version, = store.fetch(entity_id)
        return [:done, attempts] if entity.command_position >= command_data.position

        next_command = message_store.read_stream(command_data.stream_name, position: entity.command_position + 1,
                                                                           batch_size: 1).first
        return [:done, attempts] unless next_command

        attempts += 1
        begin
          handle_one(next_command, entity, version, store, entity_id)
        rescue ExpectedVersionError
          conflicts += 1
          return [:unfinished, attempts] if conflicts >= max_attempts
        end
      end
    end

    def handle_one(command_data, entity, version, store, entity_id)
      handler_class, command_class = command_entry(command_data.type)
      command = command_class.build(command_data)

      events, status, reason = reserve(command, command_class, handler_class, entity) ||
                               handler_class.new(command, entity).call

      entity_stream = store.stream_name(entity_id)
      messages = events.map { |event| event_data(event, command) }
      handled = MessageData.new(
        type: HANDLED_TYPE,
        data: { "commandId" => command.id, "commandType" => command.type, "status" => status.to_s,
                "reason" => reason }.compact,
        metadata: Message.follow_metadata(command)
      )

      before_entity_write&.call(entity_stream)
      new_version = message_store.write(messages + [handled], entity_stream,
                                        expected_version: version.nil? ? -1 : version)
      publish(command.id, entity_stream, new_version)
    end

    # Check 3. Gives the rejection when another command holds the business key, or nil.
    def reserve(command, command_class, handler_class, entity)
      reservation = command_class.reservation
      return nil unless reservation

      stream = StreamName.build(reservation.category, command.public_send(reservation.field))
      marker = MessageData.new(type: RESERVED_TYPE,
                               data: { "commandId" => command.id, "commandType" => command.type },
                               metadata: Message.follow_metadata(command))
      begin
        message_store.write([marker], stream, expected_version: -1)
        nil
      rescue ExpectedVersionError
        owner = message_store.read_stream(stream, batch_size: 1).first
        return nil if owner && owner.data["commandId"] == command.id

        handler = handler_class.new(command, entity)
        handler.reject(reservation.rejection, command, reason: reservation.reason)
        [handler.events, :rejected, reservation.reason]
      end
    end

    def event_data(event, command)
      message_data = event.to_message_data
      message_data.metadata = Message.follow_metadata(command).merge(message_data.metadata)
      message_data
    end

    def publish(command_id, entity_stream, version)
      publisher.publish(Publisher.command_topic(command_id), result(command_id).as_json)
      publisher.publish(Publisher.entity_topic(entity_stream), { "stream" => entity_stream, "version" => version.to_s })
    rescue StandardError => e
      warn "[ledger] publish failed: #{e.message}"
    end
  end
end
