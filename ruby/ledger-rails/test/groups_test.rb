# frozen_string_literal: true

require "test_helper"
require "stringio"

# The positions of a consumer group: the parts that conformance/runtime/groups.yaml cannot check.
class GroupsTest < Minitest::Test
  SHARED = "account:command+position-host"

  # Another member starts the group between the read and the first write of a member.
  class RacingStore < Ledger::Stores::Memory
    attr_accessor :race

    def write(messages, stream_name, expected_version: nil)
      if expected_version
        race = @race
        @race = nil
        race&.call
      end
      super
    end
  end

  def setup
    @store = RacingStore.new
  end

  def test_the_names_of_the_streams
    assert_equal "account:position-balances", Ledger::StreamName.position_stream("account", "balances")
    assert_equal SHARED, Ledger::StreamName.position_stream("account:command", "host")
    assert_equal "#{SHARED}+1of2", Ledger::StreamName.position_stream("account:command", "host", member: 1, size: 2)
    assert_equal SHARED, consumer.position_stream
    assert_equal SHARED, consumer(0, 1).position_stream
    assert_equal "#{SHARED}+1of2", consumer(1, 2).position_stream
  end

  def test_a_consumer_with_no_group_writes_the_same_position_as_an_old_ledger
    @store.write([Ledger::MessageData.new(type: "account.open", data: {})], "account:command-a1")
    _out, warnings = capture_io do
      assert_equal 1, consumer.position
      consumer.run_once { :handled }
      assert_equal 2, consumer.position
    end
    assert_equal [{ "position" => 1 }], data_of(SHARED)
    assert_empty warnings
  end

  def test_a_consumer_with_no_group_moves_each_group_with_one_message
    consumer.seek(7)
    assert_equal [{ "position" => 7, "groupSize" => 1 }], data_of(SHARED)
    assert_equal 8, consumer.position
    _out, warnings = capture_io { assert_equal 8, consumer(1, 2).position }
    assert_equal "[ledger] the group of 2 starts after position 7 of #{SHARED}.\n", warnings
    assert_equal [{ "position" => 7, "groupSize" => 1 }, { "position" => 7, "groupSize" => 2 }], data_of(SHARED)
  end

  def test_a_member_moves_only_itself_also_before_its_first_read
    consumer(1, 2).seek(7)
    assert_equal [{ "position" => 0, "groupStart" => 0 }, { "position" => 7, "groupStart" => 0 }],
                 data_of("#{SHARED}+1of2")
    assert_equal 8, consumer(1, 2).position
    assert_equal 1, consumer(0, 2).position
  end

  def test_one_warning_tells_that_a_group_goes_on_from_a_position_with_no_group
    write_shared(200)
    _out, warnings = capture_io { [0, 1].each { |member| consumer(member, 2).position } }
    assert_equal 1, warnings.lines.size
    assert_includes warnings, "[ledger] the group of 2 starts after position 200 of #{SHARED}"
    assert_includes warnings, "docs/views-and-processes.md"
  end

  def test_the_log_has_one_line_for_each_start_of_a_group
    _out, warnings = capture_io do
      assert_equal 1, consumer(0, 2).position
      consumer(1, 2).position
      consumer(0, 2).position
      # A host of the old size starts again during a deploy, so the group of 3 starts two times.
      [3, 2, 3].each { |size| consumer(1, size).position }
    end
    assert_equal [2, 3, 2, 3].map { |size| "[ledger] the group of #{size} starts after position 0 of #{SHARED}.\n" },
                 warnings.lines
  end

  def test_a_member_that_the_group_does_not_have_is_refused
    {
      [2, 2] => "A group of 2 has no member 2: the members are from 0 to 1",
      [-1, 2] => "A group of 2 has no member -1: the members are from 0 to 1",
      [0.5, 2] => "A group of 2 has no member 0.5: the members are from 0 to 1",
      ["1", 2] => "A group of 2 has no member 1: the members are from 0 to 1",
      [nil, 2] => "Give the member and the size of the group together",
      [1, nil] => "Give the member and the size of the group together",
      [1, 1] => "A group of 1 has no member 1: the members are from 0 to 0",
      [0, 0] => "The size of a group is a whole number of 1 or more, not 0",
      [0, 1.5] => "The size of a group is a whole number of 1 or more, not 1.5",
      [0, "2"] => "The size of a group is a whole number of 1 or more, not 2"
    }.each do |group, message|
      error = assert_raises(Ledger::ConfigurationError, group.inspect) { consumer(*group) }
      assert_equal message, error.message
    end
    assert_equal SHARED, consumer(0).position_stream
    assert_equal SHARED, consumer(nil, 1).position_stream
    assert_equal "#{SHARED}+2of3", consumer(2, 3).position_stream
  end

  def test_a_member_uses_the_start_of_the_member_that_wrote_it_first
    write_shared(5)
    @store.race = -> { consumer(1, 2).position }
    capture_io { assert_equal 6, consumer(0, 2).position }
    assert_equal [{ "position" => 5 }, { "position" => 5, "groupSize" => 2 }], data_of(SHARED)
    assert_equal [{ "position" => 5, "groupStart" => 1 }], data_of("#{SHARED}+0of2")
  end

  def test_a_member_starts_again_on_an_empty_message_store
    write_shared(200)
    member = consumer(0, 2)
    capture_io { assert_equal 201, member.position }
    @store.clear!
    assert_equal 1, member.position
  end

  def test_rewind_moves_each_member_or_one_member
    out = StringIO.new
    tools = Ledger::Tools.new(runtime, out: out)
    assert_equal [1, 1], skipped
    tools.rewind("host")
    assert_equal [1, 1], skipped
    tools.rewind("host", host: member(1))
    assert_equal [0, 1], skipped
    assert_equal ["ledger: the consumers named host start again from the first message",
                  "ledger: the consumers named host start again from the first message (only member 1 of 2)"],
                 out.string.lines.map(&:chomp)
  end

  def test_streams_lists_the_position_of_each_member
    skipped
    out = StringIO.new
    Ledger::Tools.new(runtime, out: out).streams("account:command+position")
    assert_equal([SHARED, "#{SHARED}+0of2", "#{SHARED}+1of2"], out.string.lines.drop(1).map { |line| line.split.first })
  end

  private

  def consumer(member = nil, size = nil)
    Ledger::Consumer.new(message_store: @store, category: "account:command", name: "host", group_member: member,
                         group_size: size)
  end

  def data_of(stream) = @store.read_stream(stream).map(&:data)

  def write_shared(position)
    @store.write([Ledger::MessageData.new(type: "ledger.position", data: { "position" => position })], SHARED)
  end

  def runtime
    @runtime ||= AccountFixture.runtime(@store).tap do |runtime|
      %w[g1 g2].each do |id|
        runtime.send_command("account.open", data: { "accountId" => id, "customerId" => "x" })
      end
    end
  end

  def member(number) = Ledger::Host.new(runtime, group_member: number, group_size: 2)

  def skipped = [0, 1].map { |number| member(number).consume[:skipped] }
end
