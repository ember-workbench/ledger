# frozen_string_literal: true

module Ledger
  # The position of a consumer in the message store. "The positions of a consumer" in
  # conformance/README.md has the rules, which are the same in each language:
  #
  # - A consumer with no group keeps its position in the shared stream,
  #   `<category>:position-<name>`.
  # - A member of a group keeps its position in its own stream, `<shared stream>+<member>of<size>`.
  #   The shared stream then has the start of the group: a position with a `groupSize`.
  # - When the group changes, the new consumers start at the lowest position of the old ones, so
  #   no message is lost. A consumer can get a message again.
  class ConsumerPosition
    TYPE = "ledger.position"

    # The start of a group: its members read after `position`. `version` is its place in the
    # shared stream.
    GroupStart = Struct.new(:position, :version)
    private_constant :GroupStart

    # The stream that has the position of this consumer.
    attr_reader :stream

    def initialize(message_store:, category:, name:, member: nil, size: nil)
      @message_store = message_store
      @category = category
      @name = name
      @size = checked_size(member, size)
      @shared = StreamName.position_stream(category, name)
      @stream = StreamName.position_stream(category, name, member: member || 0, size: @size)
      @start = nil
    end

    # The global position of the last message that the consumer handled, or zero. On its first
    # read, a member writes where it starts.
    def read
      loop do
        shared = @message_store.last_message(@shared)
        position = @size > 1 ? read_member(shared) : read_alone(shared)
        return position if position
      end
    end

    def write(position)
      data = { "position" => position }
      data["groupStart"] = @start.version if @start
      append(stream, data)
    end

    # Moves a member of a group. With no group, moves each consumer with the name, in a group of
    # each size.
    def move(position)
      return append(@shared, { "position" => position, "groupSize" => 1 }) if @size == 1

      read
      write(position)
    end

    private

    # The size of a group, or 1 for a consumer with no group. A member that the group does not have
    # reads no message, or leaves the messages of a member with no consumer. Nothing else shows it,
    # so it is an error.
    def checked_size(member, size)
      count = size || 1
      unless count.is_a?(Integer) && count.positive?
        raise ConfigurationError, "The size of a group is a whole number of 1 or more, not #{size}"
      end

      is_member = member.nil? ? count == 1 : member.is_a?(Integer) && (0...count).cover?(member)
      return count if is_member
      raise ConfigurationError, "Give the member and the size of the group together" if member.nil? || size.nil?

      raise ConfigurationError, "A group of #{size} has no member #{member}: the members are from 0 to #{count - 1}"
    end

    def read_alone(shared)
      return 0 unless shared
      return position_of(shared) if [nil, 1].include?(group_size_of(shared))

      lowest(shared).tap { |position| write(position) }
    end

    # Gives nil when another member wrote to the shared stream first: read it again.
    def read_member(shared)
      start = start_to_follow(shared) || start_group(shared)
      return unless start

      @start = start
      own = @message_store.last_message(stream)
      return position_of(own) if own && own.data["groupStart"] == start.version

      write(start.position)
      start.position
    end

    # The start that this member follows, or nil when it must start the group. A member that runs
    # does not follow a consumer with no group, a group of another size or a host of Ledger 0.1:
    # they run at the same time only during a deploy.
    def start_to_follow(shared)
      return unless shared

      size = group_size_of(shared)
      return GroupStart.new(position_of(shared), shared.position) if size == @size

      @start unless size == 1
    end

    # Writes the start of the group. Gives nil when another member wrote to the shared stream first.
    def start_group(shared)
      position = shared ? lowest(shared) : 0
      version = append(@shared, { "position" => position, "groupSize" => @size },
                       expected_version: shared ? shared.position : -1)
      tell(position, shared && group_size_of(shared).nil?)
      GroupStart.new(position, version)
    rescue ExpectedVersionError
      nil
    end

    # The lowest position of the consumers that used the shared stream before: each of them handled
    # its messages up to it.
    def lowest(shared)
      size = group_size_of(shared)
      members = Array.new(size || @size) do |member|
        last = @message_store.last_message(StreamName.position_stream(@category, @name, member: member, size: size || @size))
        # A member with no position since the start of its group is at the start.
        started = last && (size.nil? || last.data["groupStart"] == shared.position)
        position_of(started ? last : shared)
      end
      members << position_of(shared) if size.nil?
      members.min
    end

    def position_of(message) = message.data["position"].to_i

    # The size of the group that a position in the shared stream starts. Nil: a consumer with no
    # group wrote it.
    def group_size_of(message) = message.data["groupSize"]&.to_i

    def append(stream, data, expected_version: nil)
      @message_store.write([MessageData.new(type: TYPE, data: data)], stream, expected_version: expected_version)
    end

    # Writes one line to the log for each start: the members can get messages again after it.
    def tell(position, can_have_lost)
      lost = " If a group of Ledger 0.1 wrote that position, its members can have lost messages before it: " \
             "see \"Upgrade a group of Ledger 0.1\" in docs/views-and-processes.md"
      warn "[ledger] the group of #{@size} starts after position #{position} of #{@shared}.#{lost if can_have_lost}"
    end
  end
end
