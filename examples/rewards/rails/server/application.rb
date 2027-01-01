# frozen_string_literal: true

# The Rails server of the demo: Scribe and the Ledger engine, the demo routes, and the host in a
# thread of the web process. The views keep their rows in memory, so the host must run in the
# process of the routes. The Node and Django demos serve the same routes (../README.md).
#
#   bundle exec rackup -p 3000
#
# The database is SQLite: DATABASE_URL, or tmp/demo.sqlite3. DEMO_HOST=0 does not start the host
# thread (the tests run the host themselves).

require "logger"
require "rails"
require "active_record/railtie"
require "action_controller/railtie"
require "ledger/rails"
require_relative "../lib/rewards"

ENV["DATABASE_URL"] ||= "sqlite3:#{File.expand_path('../tmp/demo.sqlite3', __dir__)}?timeout=10000"

# The server of the demo: its clock, its user, its database and its host.
module RewardsDemo
  # The time of the demo: the system clock and an offset that POST /rewards/clock moves.
  module Clock
    @offset = 0
    @base = -> { Time.now.utc }
    @lock = Mutex.new

    def self.now = @lock.synchronize { @base.call + @offset }

    def self.advance(seconds) = @lock.synchronize { @offset += seconds }

    # Sets the real clock (the tests give a fixed time) and removes the offset.
    def self.reset!(base = -> { Time.now.utc })
      @lock.synchronize do
        @base = base
        @offset = 0
      end
    end
  end

  # The user of a request, from the X-Demo-User header: "admin", or the ID of a member.
  def self.user(request)
    id = request.headers["X-Demo-User"].to_s.strip
    return nil if id.empty?

    Rewards::DemoUser.new(id: id, admin: id == "admin")
  end

  def self.account_allowed?(user, account_id)
    Rewards.admin?(user) || (!user.nil? && Rewards.member_of(account_id) == user.id)
  end

  # The demo app of the site runs on another origin.
  class Cors
    HEADERS = {
      "access-control-allow-origin" => "*",
      "access-control-allow-methods" => "GET, POST, OPTIONS",
      "access-control-allow-headers" => "content-type, accept, x-command-client-id, x-demo-user",
      "access-control-expose-headers" => "location"
    }.freeze

    def initialize(app) = @app = app

    def call(env)
      return [204, HEADERS.dup, []] if env["REQUEST_METHOD"] == "OPTIONS"

      status, headers, body = @app.call(env)
      [status, headers.merge(HEADERS), body]
    end
  end

  # The Rails application of the demo.
  class Application < Rails::Application
    config.root = File.expand_path("..", __dir__)
    config.load_defaults 8.1
    config.eager_load = false
    config.enable_reloading = false
    config.logger = Logger.new($stdout)
    config.log_level = ENV.fetch("LOG_LEVEL", "warn").to_sym
    config.secret_key_base = ENV.fetch("SECRET_KEY_BASE", "rewards-demo" * 8)
    config.hosts.clear
    config.api_only = true
    config.middleware.insert_before 0, RewardsDemo::Cors
  end

  # Makes the tables of Scribe and Ledger when they are not there.
  def self.prepare_database!
    require Dir[File.join(Gem.loaded_specs["scribe-rails"].full_gem_path, "db/migrate/*_create_scribe_tables.rb")].first
    ActiveRecord::Base.with_connection do |connection|
      ActiveRecord::Migration.verbose = false
      CreateScribeTables.new.migrate(:up) unless connection.table_exists?(:scribe_runs)
      Ledger::Stores::ActiveRecord::Schema.create(connection) unless connection.table_exists?(:ledger_messages)
    end
  end

  # Rebuilds the views from the store: their rows are in memory.
  def self.rebuild_views!
    Rewards::VIEWS.each do |view|
      view.clear
      Ledger::Rails.runtime.rebuild_view(view.view_name)
    end
  end

  HOST_LOCK = Mutex.new

  def self.host = @host ||= Ledger::Rails::Host.new

  # Runs a block with the host. One thread at a time: the host thread or a request.
  def self.with_host(&) = HOST_LOCK.synchronize { yield host }

  # Runs the consumers until a run reads no message.
  def self.settle
    with_host { |host| 50.times { break if host.consume.values.sum.zero? } }
  end

  # Moves the time of the demo and runs the clocks at the new time. Gives the count of the
  # commands that the clocks sent.
  def self.advance(days)
    Clock.advance(days * 86_400)
    sent = with_host(&:tick)
    settle
    sent
  end

  def self.start_host!(interval: 0.2)
    Thread.new do
      loop do
        counts = with_host(&:run_once)
        sleep interval if counts.values.sum.zero?
      end
    rescue StandardError => e
      Rails.logger.error("The host stopped: #{e.class}: #{e.message}")
    end
  end
end

require_relative "demo_controller"

Scribe.configure do |config|
  config.current_user = ->(controller) { RewardsDemo.user(controller.request) }
  config.user_id = ->(user) { user&.id }
end

Ledger::Rails.configure do |config|
  config.handlers = [Rewards::AccountHandler, Rewards::TransferHandler]
  config.presenters = [Rewards.presenter(allowed: ->(user, id) { RewardsDemo.account_allowed?(user, id) })]
  config.views = Rewards::VIEWS
  config.processes = [Rewards::TransferProcess]
  config.clocks = [Rewards::ExpiryClock]
  config.clock = -> { RewardsDemo::Clock.now }
  config.inspect_allowed = ->(user) { Rewards.admin?(user) }
end

Rails.application.initialize!

Rails.application.routes.draw do
  mount Scribe::Rails::Engine => "/scribe"
  mount Ledger::Rails::Engine => "/ledger"
  get "/rewards/views/:name/:id", to: "rewards_demo/demo#view", constraints: { id: %r{[^/]+} }
  get "/rewards/accounts", to: "rewards_demo/demo#accounts"
  get "/rewards/clock", to: "rewards_demo/demo#clock"
  post "/rewards/clock", to: "rewards_demo/demo#advance"
end

FileUtils.mkdir_p(File.expand_path("../tmp", __dir__))
RewardsDemo.prepare_database!
RewardsDemo.rebuild_views!
RewardsDemo.start_host! unless ENV["DEMO_HOST"] == "0"
