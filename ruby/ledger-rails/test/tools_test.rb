# frozen_string_literal: true

require "test_helper"
require "stringio"
require "tmpdir"

class ToolsTest < Minitest::Test
  def setup
    @store = Ledger::Stores::Memory.new
    @runtime = AccountFixture.runtime(@store)
    @out = StringIO.new
    @tools = Ledger::Tools.new(@runtime, out: @out)
    send_command("account.open", "c1", "accountId" => "a1", "customerId" => "x")
    send_command("account.deposit", "c2", "accountId" => "a1", "depositId" => "d1", "amount" => 10)
  end

  def test_streams_prints_a_table
    assert_equal 0, @tools.streams("account")
    header, row = @out.string.lines
    assert_match(/\Astream\s+version\s+last type\s+last time\z/, header.chomp)
    assert_match(/\Aaccount-a1\s+3\s+ledger.handled\s+\d{4}-/, row)
  end

  def test_read_prints_json_lines
    @tools.read("account-a1", position: "2", limit: "1")
    message = JSON.parse(@out.string)
    assert_equal %w[Deposited 2], message.values_at("type", "position")
  end

  def test_replay_prints_the_entity_after_each_message
    @tools.replay("account-a1")
    rows = @out.string.lines.map { |line| JSON.parse(line) }
    assert_equal([0, 0, 10, 10], rows.map { |row| row["entity"]["balance"] })
  end

  def test_drop_snapshots_counts_the_entities
    @tools.drop_snapshots("account")
    assert_equal "ledger: dropped the snapshots of 0 entities\n", @out.string
  end

  def test_rebuild_and_rewind_name_a_view
    @tools.rebuild("account_activity")
    @tools.rewind("account_activity")
    assert_equal ["ledger: 1 event applied to account_activity",
                  "ledger: the consumers named account_activity start again from the first message"],
                 @out.string.lines.map(&:chomp)
    assert_raises(Ledger::ConfigurationError) { @tools.rewind("nothing") }
  end

  def test_contract_writes_the_file
    path = File.join(Dir.mktmpdir("ledger-tools"), "contract.json")
    @tools.contract(path)
    assert_equal "ledger: wrote #{path}\n", @out.string
    assert JSON.parse(File.read(path)).key?("commands")
  end

  def test_conformance_runs_the_store_suite
    assert_equal 0, @tools.conformance
    assert_match(/^ledger: \d+ passed, 0 failed, \d+ skipped$/, @out.string)
    refute_match(/^FAIL/, @out.string)
  end

  def test_conformance_gives_1_when_a_case_fails
    store = Ledger::Stores::Memory.new
    store.define_singleton_method(:stream_version) { |_stream_name| 99 }
    tools = Ledger::Tools.new(AccountFixture.runtime(store), out: @out)
    assert_equal 1, tools.conformance
    assert_match(/^FAIL /, @out.string)
  end

  private

  def send_command(type, id, data)
    result = @runtime.send_command(type, data: data, id: id)
    assert_equal :accepted, result.status
  end
end
