# frozen_string_literal: true

module Ledger
  # Reads one category in global position order, from its last position, and gives each message
  # to a block. It keeps its position in the stream `<category>:position-<name>`
  # (`account:command+position-<name>` for a category with types). A member of a group keeps it in
  # its own stream, `<category>:position-<name>+<member>of<size>`.
  #
  #   consumer = Ledger::Consumer.new(message_store: store, category: "account:command", name: "host")
  #   consumer.run_once { |message| runtime.consume_command(message) }
  #
  # When the block gives :unfinished, the consumer stops before that message, so the next run
  # gives it again. `correlation:` reads only the messages with a `correlationStreamName` of
  # that category.
  class Consumer
    POSITION_TYPE = ConsumerPosition::TYPE

    # The position of a run: the next global position, and the count of the messages since the last
    # write of the position.
    Progress = Struct.new(:next_position, :since_write)
    private_constant :Progress

    attr_reader :message_store, :category, :name, :batch_size, :position_interval, :group_member, :group_size

    def initialize(message_store:, category:, name: "default", batch_size: 100, position_interval: 100,
                   group_member: nil, group_size: nil, correlation: nil)
      @message_store = message_store
      @category = category
      @name = name
      @batch_size = batch_size
      @position_interval = position_interval
      @group_member = group_member
      @group_size = group_size
      @correlation = correlation
      @position = ConsumerPosition.new(message_store: message_store, category: category, name: name,
                                       member: group_member, size: group_size)
    end

    def position_stream = @position.stream

    # The global position of the next message to read. On its first read, a member of a group writes
    # where it starts.
    def position = @position.read + 1

    # Reads until there are no new messages. Gives a count for each outcome of the block.
    def run_once(&handle)
      counts = Hash.new(0)
      progress = Progress.new(position, 0)
      loop do
        batch = read_batch(progress.next_position)
        finished = batch.all? { |message| finish(message, counts, progress, &handle) }
        break if !finished || batch.size < batch_size
      end
      write_position(progress.next_position - 1) if progress.since_write.positive?
      counts
    end

    # Moves the consumer to a position: the next read starts after `global_position`. Zero reads
    # the category again from the start. A consumer with no group also moves each member of a group
    # with its name. A member moves only itself.
    def seek(global_position)
      @position.move(global_position)
    end

    private

    def read_batch(position)
      message_store.read_category(category, position: position, batch_size: batch_size, correlation: @correlation,
                                            consumer_group_member: @group_member, consumer_group_size: @group_size)
    end

    # Gives one message to the block. Gives false when the block did not finish it.
    def finish(message, counts, progress)
      outcome = yield(message)
      counts[outcome] += 1
      return false if outcome == :unfinished

      progress.next_position = message.global_position + 1
      progress.since_write += 1
      if progress.since_write >= position_interval
        write_position(message.global_position)
        progress.since_write = 0
      end
      true
    end

    def write_position(global_position)
      @position.write(global_position)
    end
  end
end
