# frozen_string_literal: true

require "test_helper"
require "tmpdir"
require "securerandom"

ENV["DEMO_HOST"] = "0"
ENV["DATABASE_URL"] = "sqlite3:#{File.join(Dir.mktmpdir('rewards-demo'), 'demo.sqlite3')}?timeout=10000"
require_relative "../server/application"

# The HTTP routes of the demo server. The Node and Django demos have the same tests.
class ServerTest < ActionDispatch::IntegrationTest
  self.app = Rails.application

  START = "2026-03-01T10:00:00.000Z"
  ACCOUNT = "m1+gold"

  def setup
    Ledger::Stores::ActiveRecord.new.clear!
    [Scribe::Reply, Scribe::Run, Scribe::Change, Scribe::LogEntry].each(&:delete_all)
    Ledger::Rails.reset!
    RewardsDemo::Clock.reset!(-> { Time.iso8601(START) })
    RewardsDemo.instance_variable_set(:@host, nil)
    Rewards::VIEWS.each(&:clear)
  end

  def run_command(user, command, args = {}, context = { points_account: ACCOUNT })
    client_id = SecureRandom.uuid
    headers = { "CONTENT_TYPE" => "application/vnd.api+json", "X-Command-Client-Id" => client_id }
    headers["X-Demo-User"] = user if user
    body = { data: { type: "command-runs", attributes: { command: command, arguments: args, context: context } } }
    post "/scribe/command-runs", params: JSON.generate(body), headers: headers
    [response.status, JSON.parse(response.body).dig("data", "attributes", "result"), client_id]
  end

  def get_json(user, path)
    get path, headers: user ? { "X-Demo-User" => user } : {}
    [response.status, JSON.parse(response.body)]
  end

  def post_json(user, path, body)
    post path, params: JSON.generate(body), headers: { "CONTENT_TYPE" => "application/json", "X-Demo-User" => user }
    [response.status, JSON.parse(response.body)]
  end

  def open_and_earn(points = 100, expiry_time = "2026-04-01T00:00:00Z")
    run_command("m1", "points.open_account")
    run_command("m1", "points.earn", { reference: "o1", points: points, source: "purchase", expiryTime: expiry_time })
    RewardsDemo.settle
  end

  def test_a_direct_command_answers_201_with_the_result
    status, result, client_id = run_command("m1", "points.open_account")
    assert_equal 201, status
    assert_equal "accepted", result["status"]
    assert_equal "ledger.command.#{client_id}", result["topic"]
    assert_equal "/ledger/commands/#{client_id}", result["location"]
    assert_equal(["AccountOpened"], result["events"].map { |event| event["type"] })
  end

  def test_an_async_command_is_pending_and_the_host_finishes_it
    run_command("m1", "points.open_account")
    status, result, client_id = run_command("m1", "points.earn", { reference: "o1", points: 100, source: "purchase",
                                                                   expiryTime: "2026-04-01T00:00:00Z" })
    assert_equal 201, status
    assert_equal "pending", result["status"]
    assert_equal "pending", get_json("m1", "/ledger/commands/#{client_id}").last["status"]

    RewardsDemo.settle
    done = get_json("m1", "/ledger/commands/#{client_id}").last
    assert_equal "accepted", done["status"]
    assert_equal(["PointsEarned"], done["events"].map { |event| event["type"] })
  end

  def test_the_presenter_and_the_views_are_for_the_member_and_the_admin
    open_and_earn
    status, wallet = get_json("m1", "/ledger/presenters/points_account/#{ACCOUNT}")
    assert_equal 200, status
    assert_equal({ "status" => "open", "balance" => 100, "available" => 100, "pending" => 0 },
                 wallet["data"].slice("status", "balance", "available", "pending"))
    assert_equal 403, get_json("m2", "/ledger/presenters/points_account/#{ACCOUNT}").first

    balances = get_json("m1", "/rewards/views/rewards_balances/#{ACCOUNT}").last["data"]
    assert_equal [true, "open", 100], balances.values_at("exists", "status", "balance")
    rows = get_json("m1", "/rewards/views/rewards_statement/#{ACCOUNT}").last.dig("data", "rows")
    assert_equal([["earned", 100, "o1", 100, START]],
                 rows.map { |row| row.values_at("kind", "points", "reference", "balance", "time") })
    assert_equal 403, get_json("m2", "/rewards/views/rewards_statement/#{ACCOUNT}").first
    assert_equal 403, get_json("m1", "/rewards/views/rewards_liability/gold").first
    assert_equal [{ "month" => "2026-03", "earned" => 100, "redeemed" => 0, "expired" => 0, "outstanding" => 100 }],
                 get_json("admin", "/rewards/views/rewards_liability/gold").last.dig("data", "months")
    assert_equal 404, get_json("admin", "/rewards/views/nothing/x").first
    accounts = get_json("admin", "/rewards/accounts").last["data"]
    assert_equal([[ACCOUNT, 100]], accounts.map { |row| row.values_at("accountId", "balance") })
    assert_equal 403, get_json("m1", "/rewards/accounts").first
  end

  def test_the_policies_refuse_another_member_an_admin_command_and_an_internal_command
    open_and_earn
    adjust = { adjustmentId: "j1", points: 5, reasonCode: "goodwill", expiryTime: "2026-05-01T00:00:00Z" }
    assert_equal 403, run_command("m2", "points.redeem", { redemptionId: "r1", points: 10 }).first
    assert_equal 403, run_command(nil, "points.redeem", { redemptionId: "r1", points: 10 }).first
    assert_equal 403, run_command("m1", "points.adjust", adjust).first
    assert_equal 403, run_command("admin", "points.expire").first
    assert_equal "accepted", run_command("admin", "points.adjust", adjust)[1]["status"]
    assert_equal "accepted", run_command("m1", "points.redeem", { redemptionId: "r1", points: 10 })[1]["status"]
  end

  def test_the_time_of_the_demo_moves_and_the_expiry_clock_expires_the_points
    open_and_earn(100, "2026-03-10T00:00:00Z")
    assert_equal 403, post_json("m1", "/rewards/clock", { days: 10 }).first
    assert_equal 400, post_json("admin", "/rewards/clock", { days: -1 }).first
    status, moved = post_json("admin", "/rewards/clock", { days: 10 })
    assert_equal 200, status
    assert_equal({ "now" => "2026-03-11T10:00:00.000Z", "sent" => 1 }, moved["data"])
    assert_equal "2026-03-11T10:00:00.000Z", get_json("m1", "/rewards/clock").last.dig("data", "now")
    assert_equal 0, get_json("m1", "/rewards/views/rewards_balances/#{ACCOUNT}").last.dig("data", "balance")
    rows = get_json("m1", "/rewards/views/rewards_statement/#{ACCOUNT}").last.dig("data", "rows")
    assert_equal([["earned", 100, START], ["expired", -100, "2026-03-11T10:00:00.000Z"]],
                 rows.map { |row| row.values_at("kind", "points", "time") })
  end

  def test_the_cors_preflight_and_headers
    process :options, "/scribe/command-runs"
    assert_equal 204, response.status
    assert_includes response.headers["access-control-allow-headers"], "x-demo-user"
    get_json("m1", "/rewards/clock")
    assert_equal "*", response.headers["access-control-allow-origin"]
  end

  def test_the_scribe_catalog_lists_the_commands_of_the_user
    ids = get_json("m1", "/scribe/commands").last["data"].map { |command| command["id"] }
    assert_includes ids, "points.redeem"
    refute_includes ids, "points.adjust"
    refute_includes ids, "points.expire"
    redeem = get_json("m1", "/scribe/commands").last["data"].find { |command| command["id"] == "points.redeem" }
    assert_equal ["points_account"], redeem.dig("attributes", "needs")
    assert_equal %w[points redemptionId], redeem.dig("attributes", "arguments", "properties").keys.sort
    admin = get_json("admin", "/scribe/commands").last["data"].map { |command| command["id"] }
    assert_includes admin, "points.adjust"
    refute_includes admin, "points.send_transfer"
  end

  def test_a_run_needs_the_account_in_the_context
    assert_equal 422, run_command("m1", "points.redeem", { redemptionId: "r1", points: 10 }, {}).first
  end
end
