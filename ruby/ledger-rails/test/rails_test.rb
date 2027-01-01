# frozen_string_literal: true

require "test_helper"
require "tmpdir"
require "logger"
require "rails"
require "active_record/railtie"
require "action_controller/railtie"
require "active_job/railtie"
require "ledger/rails"
require "json_schemer"
require "minitest/mock"
require_relative "support/points"

ENV["DATABASE_URL"] = "sqlite3:#{File.join(Dir.mktmpdir('ledger-rails'), 'app.sqlite3')}?timeout=10000"

module LedgerDummy
  class Application < Rails::Application
    config.root = Dir.mktmpdir("ledger-dummy")
    config.load_defaults 8.1
    config.eager_load = false
    config.logger = Logger.new(nil)
    config.secret_key_base = "ledger" * 16
    config.hosts.clear
    config.api_only = true
    config.active_job.queue_adapter = :test
  end

  PUBLISHER = Ledger::Publisher::Memory.new
end

Scribe.configure do |config|
  config.current_user = ->(controller) { controller.request.headers["X-User"].presence }
  config.user_id = ->(user) { user&.to_s }
end

Ledger::Rails.configure do |config|
  config.handlers = ["Points::Handler"]
  config.presenters = ["Points::PRESENTER"]
  config.views = ["Points::Balances"]
  config.publisher = LedgerDummy::PUBLISHER
  config.inspect_allowed = ->(user) { user == "admin" }
end

Rails.application.initialize!
Rails.application.routes.draw do
  mount Scribe::Rails::Engine => "/scribe"
  mount Ledger::Rails::Engine => "/ledger"
end

ActiveRecord::Migration.verbose = false
Dir[File.join(Gem.loaded_specs["scribe-rails"].full_gem_path, "db/migrate/*.rb")].each { |file| require file }
ActiveRecord::Base.with_connection do |connection|
  CreateScribeTables.new.migrate(:up)
  Ledger::Stores::ActiveRecord::Schema.create(connection)
  connection.create_table(:points_balances, force: true) do |t|
    t.string :account_id, null: false, index: { unique: true }
    t.integer :balance, null: false
    t.integer :version, null: false
  end
end

class RailsTest < ActionDispatch::IntegrationTest
  self.app = Rails.application

  def setup
    Ledger::Stores::ActiveRecord.new.clear! # The runtime cache stays: the store finds stale entries.
    Points::BalanceRow.delete_all
    [Scribe::Reply, Scribe::Run, Scribe::Change, Scribe::LogEntry].each(&:delete_all)
    LedgerDummy::PUBLISHER.publications.clear
  end

  def run_command(command, arguments: {}, context: {}, user: "alice", client_id: SecureRandom.uuid)
    body = { data: { type: "command-runs", attributes: { command: command, arguments: arguments, context: context } } }
    headers = { "CONTENT_TYPE" => "application/vnd.api+json", "X-Command-Client-Id" => client_id }
    headers["X-User"] = user if user
    post "/scribe/command-runs", params: JSON.generate(body), headers: headers
    JSON.parse(response.body)
  end

  def result_of(document) = document.dig("data", "attributes", "result")

  def open_account(id = "a1", user: "alice")
    result_of(run_command("points.open", arguments: { accountId: id, owner: user }, user: user))
  end

  def test_a_direct_command_answers_201_with_the_result
    client_id = SecureRandom.uuid
    document = run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id)

    assert_equal 201, response.status
    result = result_of(document)
    assert_equal "accepted", result["status"]
    assert_equal(["points.opened"], result["events"].map { |event| event["type"] })
    assert_equal "ledger.command.#{client_id}", result["topic"]
    assert_equal "/ledger/commands/#{client_id}", result["location"]

    command = Ledger::Rails.runtime.message_store.message_by_id(client_id)
    assert_equal "points:command-a1", command.stream_name
    assert_equal "alice", command.metadata["userId"]
  end

  def test_the_same_client_id_replays_the_first_answer
    client_id = SecureRandom.uuid
    first = run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id)
    again = run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id)
    assert_equal 200, response.status
    assert_equal first, again

    # With no Scribe reply (a crash after the write), Ledger's check 1 gives the first result.
    Scribe::Reply.delete_all
    third = result_of(run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id))
    assert_equal 201, response.status
    assert third["replayed"]
    assert_equal "accepted", third["status"]
    assert_equal 2, Ledger::Rails.runtime.message_store.read_stream("points-a1").size
  end

  def test_a_replay_compares_the_user
    client_id = SecureRandom.uuid
    Ledger::Rails.runtime.send_command("points.open", id: client_id, data: { "accountId" => "a1", "owner" => "alice" })
    Points::Open.stub(:allowed?, true) do
      run_command("points.open", arguments: { accountId: "a2", owner: "bob" }, user: nil, client_id: client_id)
    end
    assert_equal 409, response.status
  end

  def test_the_client_id_of_another_user_is_a_conflict
    client_id = SecureRandom.uuid
    run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id)
    document = run_command("points.open", arguments: { accountId: "a1", owner: "bob" }, user: "bob",
                                          client_id: client_id)
    assert_equal 409, response.status
    assert_equal "bad-header", document["errors"].first["code"]
    assert_equal "X-Command-Client-Id", document["errors"].first.dig("source", "header")
  end

  def test_the_entity_id_comes_from_the_context_and_a_rejection_is_a_result
    open_account
    arguments = { creditId: "r1", points: 10 }
    first = result_of(run_command("points.credit", arguments: arguments, context: { points_account: "a1" }))
    assert_equal "accepted", first["status"]

    second = result_of(run_command("points.credit", arguments: arguments, context: { points_account: "a1" }))
    assert_equal 201, response.status
    assert_equal "rejected", second["status"]
    assert_equal "duplicate_reference", second["reason"]
    assert_equal(["points.credit_rejected"], second["events"].map { |event| event["type"] })
  end

  def test_scribe_checks_the_arguments_the_needs_and_the_policy
    run_command("points.credit", arguments: { creditId: "r1" }, context: { points_account: "a1" })
    assert_equal 422, response.status

    run_command("points.credit", arguments: { creditId: "r1", points: 5 })
    assert_equal 422, response.status

    run_command("points.open", arguments: { accountId: "a1", owner: "x" }, user: nil)
    assert_equal 403, response.status

    assert_empty Ledger::Rails.runtime.message_store.read_category("points:command")
  end

  def test_an_async_command_is_pending_until_the_consumer_handles_it
    open_account
    run_command("points.credit", arguments: { creditId: "r1", points: 10 }, context: { points_account: "a1" })
    client_id = SecureRandom.uuid
    result = result_of(run_command("points.debit", arguments: { debitId: "d1", points: 4 },
                                                   context: { points_account: "a1" }, client_id: client_id))
    # Scribe 1.0 answers 201 for each run. The status of the result is pending.
    assert_equal "pending", result["status"]

    get "/ledger/commands/#{client_id}", headers: { "X-User" => "alice" }
    assert_equal "pending", JSON.parse(response.body)["status"]

    counts = Ledger::Rails::Host.new.run_once
    assert_equal 1, counts[:handled]

    get "/ledger/commands/#{client_id}", headers: { "X-User" => "alice" }
    body = JSON.parse(response.body)
    assert_equal "accepted", body["status"]
    assert_equal(["points.debited"], body["events"].map { |event| event["type"] })

    published = LedgerDummy::PUBLISHER.on("ledger.command.#{client_id}")
    assert_equal(["accepted"], published.map { |payload| payload["status"] })
  end

  def test_the_result_of_a_command_is_only_for_its_user
    client_id = SecureRandom.uuid
    run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id)

    get "/ledger/commands/#{client_id}", headers: { "X-User" => "bob" }
    assert_equal 404, response.status
    get "/ledger/commands/#{SecureRandom.uuid}", headers: { "X-User" => "alice" }
    assert_equal 404, response.status
  end

  # A process and a clock send commands with no user. A user with no ID did not send them.
  def test_a_user_with_no_id_does_not_get_the_result_of_a_command_with_no_user
    user_id = Ledger::Rails.config.user_id
    result = Ledger::Rails.runtime.send_command("points.open", data: { "accountId" => "a1", "owner" => "alice" })
    [nil, ""].each do |id|
      Ledger::Rails.configure { |config| config.user_id = ->(_user) { id } }
      refute Ledger::Rails.command_allowed?("guest", result.command_id)
      refute Ledger::Rails.authorize_topic("guest", "ledger.command.#{result.command_id}")
    end
    Ledger::Rails.configure { |config| config.user_id = :size.to_proc }
    data = { "accountId" => "a2", "owner" => "x" }
    mine = Ledger::Rails.runtime.send_command("points.open", data: data, metadata: { "userId" => 5 })
    assert Ledger::Rails.command_allowed?("alice", mine.command_id)
  ensure
    Ledger::Rails.configure { |config| config.user_id = user_id }
  end

  def test_a_replay_that_the_transaction_cannot_see_is_a_conflict
    client_id = SecureRandom.uuid
    run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id)
    Scribe::Reply.delete_all
    store = Ledger::Rails.runtime.message_store
    store.define_singleton_method(:message_by_id) { |_id| nil }
    document = run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id)
    assert_equal 409, response.status
    assert_equal "bad-header", document["errors"].first["code"]
  ensure
    Ledger::Rails.reset!
  end

  def test_a_presenter_has_a_policy
    open_account
    get "/ledger/presenters/points_account/a1", headers: { "X-User" => "alice" }
    assert_equal 200, response.status
    body = JSON.parse(response.body)
    assert_equal({ "balance" => 0, "status" => "open" }, body["data"])
    assert_equal "points-a1", body["streamName"]
    assert_equal "1", body["version"]

    get "/ledger/presenters/points_account/a1", headers: { "X-User" => "bob" }
    assert_equal 403, response.status
    get "/ledger/presenters/nothing/a1", headers: { "X-User" => "alice" }
    assert_equal 404, response.status
  end

  def test_the_topic_policy_for_dovetail
    client_id = SecureRandom.uuid
    run_command("points.open", arguments: { accountId: "a1", owner: "alice" }, client_id: client_id)

    assert Ledger::Rails.authorize_topic("alice", "ledger.command.#{client_id}")
    refute Ledger::Rails.authorize_topic("bob", "ledger.command.#{client_id}")
    assert Ledger::Rails.authorize_topic("alice", "ledger.entity.points-a1")
    refute Ledger::Rails.authorize_topic("bob", "ledger.entity.points-a1")
    refute Ledger::Rails.authorize_topic("alice", "ledger.entity.points-a1", "write")
    assert_nil Ledger::Rails.authorize_topic("alice", "note:1")
  end

  # The cache must not keep the events of a transaction that rolled back.
  def test_a_rolled_back_request_leaves_no_state_in_the_cache
    runtime = Ledger::Rails.runtime
    ActiveRecord::Base.transaction do
      runtime.send_command("points.open", data: { "accountId" => "a3", "owner" => "alice" })
      runtime.send_command("points.credit", data: { "accountId" => "a3", "creditId" => "r1", "points" => 50 })
      raise ActiveRecord::Rollback
    end

    result = runtime.send_command("points.open", data: { "accountId" => "a3", "owner" => "bob" })
    assert_equal :accepted, result.status
    entity, version, = runtime.store_for("points").fetch("a3")
    assert_equal ["bob", 0, 1], [entity.owner, entity.balance, version]
  end

  def test_an_inline_view_writes_in_the_transaction_of_the_events
    open_account("a5")
    run_command("points.credit", arguments: { creditId: "r5", points: 30 }, context: { points_account: "a5" })
    assert_equal([30, 2], Points::BalanceRow.find_by!(account_id: "a5").then { |row| [row.balance, row.version] })

    runtime = Ledger::Rails.runtime
    ActiveRecord::Base.transaction do
      runtime.send_command("points.open", data: { "accountId" => "a6", "owner" => "alice" })
      assert Points::BalanceRow.exists?(account_id: "a6")
      raise ActiveRecord::Rollback
    end
    refute Points::BalanceRow.exists?(account_id: "a6")
  end

  def test_a_nested_transaction_of_the_store_that_fails_keeps_no_write
    store = Ledger::Rails.runtime.message_store
    write = ->(type, **options) { store.write([Ledger::MessageData.new(type: type)], "nested-1", **options) }
    ActiveRecord::Base.transaction do
      write.call("Before")
      assert_raises(RuntimeError) do
        store.transaction do
          write.call("Inner")
          raise "failed"
        end
      end
      write.call("After", expected_version: 0)
    end
    assert_equal %w[Before After], store.read_stream("nested-1").map(&:type)
  end

  def test_the_rebuild_task_rebuilds_a_view
    open_account("a7")
    run_command("points.credit", arguments: { creditId: "r7", points: 12 }, context: { points_account: "a7" })
    Points::BalanceRow.update_all(balance: 999)

    load_ledger_tasks
    assert_output(/2 events applied to points_balances/) do
      Rake::Task["ledger:rebuild"].execute(Rake::TaskArguments.new([:name], ["points_balances"]))
    end
    assert_equal 12, Points::BalanceRow.find_by!(account_id: "a7").balance
  end

  def test_the_inspection_tasks_read_the_streams
    open_account("a8")
    run_command("points.credit", arguments: { creditId: "r8", points: 5 }, context: { points_account: "a8" })
    load_ledger_tasks

    assert_output(/points-a8\s+3\s+ledger.handled/) do
      Rake::Task["ledger:streams"].execute(Rake::TaskArguments.new([:category], ["points"]))
    end
    output, = capture_io do
      Rake::Task["ledger:read"].execute(Rake::TaskArguments.new(%i[name position limit], %w[points-a8 2]))
    end
    assert_equal(%w[points.credited ledger.handled], output.lines.map { |line| JSON.parse(line)["type"] })
    output, = capture_io do
      Rake::Task["ledger:replay"].execute(Rake::TaskArguments.new([:stream], ["points-a8"]))
    end
    assert_equal 5, JSON.parse(output.lines.last)["entity"]["balance"]
  end

  def test_the_rewind_task_moves_each_member_or_one_member
    load_ledger_tasks
    rewind = lambda do |*values|
      Rake::Task["ledger:rewind"].execute(Rake::TaskArguments.new(%i[name group_member group_size], values))
    end

    assert_output(/named host start again from the first message$/) { rewind.call("host") }
    assert_output(/first message \(only member 1 of 2\)$/) { rewind.call("host", "1", "2") }
    _out, message = capture_io { assert_raises(SystemExit) { rewind.call("host", "1") } }
    assert_match(/give the member and the size of the group together/, message)
  end

  def test_the_conformance_task_needs_a_confirmation
    load_ledger_tasks
    ENV.delete("CONFIRM")
    error = assert_raises(SystemExit) do
      capture_io { Rake::Task["ledger:conformance"].execute }
    end
    assert_equal 1, error.status
  ensure
    ENV.delete("CONFIRM")
  end

  def test_each_task_has_one_action
    load_ledger_tasks
    tasks = Rake::Task.tasks.select { |task| task.name.start_with?("ledger:") }
    assert_includes tasks.map(&:name), "ledger:snapshots:drop"
    tasks.each { |task| assert_equal 1, task.actions.size, task.name }
  end

  def test_the_inspect_routes_are_for_the_allowed_users
    open_account("a9")
    run_command("points.credit", arguments: { creditId: "r9", points: 4 }, context: { points_account: "a9" })

    get "/ledger/inspect/streams/points-a9", headers: { "X-User" => "alice" }
    assert_response 403

    get "/ledger/inspect/streams/points-a9", params: { position: "2" }, headers: { "X-User" => "admin" }
    assert_response 200
    body = JSON.parse(response.body)
    assert_equal(%w[points.credited ledger.handled], body["messages"].map { |message| message["type"] })
    assert_equal "2", body["messages"].first["position"]
    assert_equal([0, 0, 4, 4], body["entities"].map { |row| row["entity"]["balance"] })

    get "/ledger/inspect/streams/points:command-a9", headers: { "X-User" => "admin" }
    body = JSON.parse(response.body)
    assert_equal(%w[points.open points.credit], body["messages"].map { |message| message["type"] })
    assert_nil body["entities"]

    get "/ledger/inspect/categories/points", headers: { "X-User" => "admin" }
    assert_equal([{ "streamName" => "points-a9", "version" => "3" }],
                 JSON.parse(response.body)["streams"].map { |row| row.slice("streamName", "version") })

    get "/ledger/inspect/streams/points-a9", params: { limit: "x" }, headers: { "X-User" => "admin" }
    assert_response 400
  end

  def test_the_host_is_a_ledger_host
    host = Ledger::Rails::Host.new
    assert_kind_of Ledger::Host, host
    assert_equal(["points:command"], host.consumers.map { |(consumer, _)| consumer.category })
  end

  def test_topics_are_published_after_the_commit
    publications = LedgerDummy::PUBLISHER.publications
    ActiveRecord::Base.transaction do
      Ledger::Rails.runtime.send_command("points.open", data: { "accountId" => "a2", "owner" => "alice" })
      assert_empty publications
    end
    assert_equal(["ledger.command.", "ledger.entity.points-a2"],
                 publications.map { |(topic, _)| topic.start_with?("ledger.command.") ? "ledger.command." : topic })
  end

  def test_a_publisher_that_fails_after_the_commit_does_not_fail_the_request
    published = []
    failing = Object.new
    failing.define_singleton_method(:publish) do |topic, _payload|
      published << topic.split(".")[1]
      raise "the publisher is down"
    end
    Ledger::Rails.configure { |config| config.publisher = failing }
    _output, warnings = capture_io do
      ActiveRecord::Base.transaction do
        Ledger::Rails.runtime.send_command("points.open", data: { "accountId" => "a10", "owner" => "alice" })
        assert_empty published
      end
      Ledger::Rails.runtime.send_command("points.open", data: { "accountId" => "a11", "owner" => "alice" })
    end
    assert_equal %w[command entity command entity], published
    assert_equal 4, warnings.scan("[ledger] publish failed: the publisher is down").size
    assert_equal([1, 1], %w[a10 a11].map { |id| Ledger::Rails.runtime.message_store.stream_version("points-#{id}") })
  ensure
    Ledger::Rails.configure { |config| config.publisher = LedgerDummy::PUBLISHER }
  end

  def test_the_dovetail_publisher_sends_json_api_documents
    server = Ledger::Publisher::Memory.new
    publisher = Ledger::Rails::DovetailPublisher.new(server: server)
    publisher.publish("ledger.command.c1", { "status" => "accepted" })
    publisher.publish("ledger.entity.points-a1", { "stream" => "points-a1", "version" => "3" })

    assert_equal({ "data" => { "type" => "ledger-command-results", "id" => "c1",
                               "attributes" => { "status" => "accepted" } } }, server.on("ledger.command.c1").first)
    assert_equal "ledger-entity-changes", server.on("ledger.entity.points-a1").first.dig("data", "type")
    assert_equal "points-a1", server.on("ledger.entity.points-a1").first.dig("data", "id")
  end

  def test_the_clock_setting_gives_the_time_of_the_runtime
    time = Time.utc(2026, 3, 1, 10)
    Ledger::Rails.configure { |config| config.clock = -> { time } }
    assert_equal time, Ledger::Rails.runtime.clock.call
    result = Ledger::Rails.runtime.send_command("points.open", data: { "accountId" => "c1", "owner" => "alice" })
    assert_equal "2026-03-01T10:00:00.000Z",
                 Ledger::Rails.runtime.message_store.message_by_id(result.command_id).metadata["commandTime"]
  ensure
    Ledger::Rails.configure { |config| config.clock = nil }
  end

  def test_the_scribe_catalog_has_the_ledger_commands
    get "/scribe/commands", headers: { "X-User" => "alice" }
    commands = JSON.parse(response.body)["data"].to_h { |command| [command["id"], command["attributes"]] }

    assert_equal ["points.credit", "points.debit", "points.open"], commands.keys.sort
    assert_equal "Credit points", commands["points.credit"]["title"]
    assert_equal ["points_account"], commands["points.credit"]["needs"]
    refute_includes commands["points.credit"]["arguments"]["properties"].keys, "accountId"
    assert_equal %w[creditId points], commands["points.credit"]["arguments"]["required"].sort
  end

  def test_the_contract_task_writes_the_contract
    load_ledger_tasks
    path = File.join(Dir.mktmpdir("ledger-contract"), "ledger-contract.json")
    ENV["CONTRACT"] = path
    assert_output(/ledger: wrote/) { Rake::Task["ledger:contract"].execute }
    assert_equal 3, JSON.parse(File.read(path))["commands"].size
  ensure
    ENV.delete("CONTRACT")
  end

  def test_the_contract_matches_its_schema
    contract = JSON.parse(Ledger::Contract.new(Ledger::Rails.runtime).to_json)
    schema = JSONSchemer.schema(Pathname.new(File.join(Ledger::Conformance.root, "contract.schema.json")))
    assert_empty(schema.validate(contract).map { |error| error["error"] })

    credit = contract["commands"].find { |command| command["type"] == "points.credit" }
    assert_equal({ "category" => "creditReference", "field" => "creditId" }, credit["reservation"])
    assert_equal "points_account", credit["entityFrom"]
    assert_nil contract["commands"].find { |command| command["type"] == "points.open" }["entityFrom"]
    assert_equal "async", contract["commands"].find { |command| command["type"] == "points.debit" }["mode"]
  end

  def load_ledger_tasks
    require "rake"
    Rails.application.load_tasks if Rake::Task.tasks.none? { |task| task.name == "ledger:contract" }
  end
end
