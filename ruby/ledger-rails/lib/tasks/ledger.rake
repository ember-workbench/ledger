# frozen_string_literal: true

namespace :ledger do
  tools = -> { Ledger::Tools.new(Ledger::Rails.runtime) }
  finish = ->(status) { exit(status) unless status.zero? }

  desc "Run the consumers (commands, async views, processes) and the clocks until the process stops"
  task consume: :environment do
    host = Ledger::Rails::Host.new
    %w[INT TERM].each { |signal| trap(signal) { host.stop } }
    host.run
  end

  desc "Clear a view and apply each event again: ledger:rebuild[account_balances]"
  task :rebuild, [:name] => :environment do |_task, args|
    finish.call(tools.call.rebuild(args.fetch(:name)))
  end

  desc "Write ledger-contract.json, for Millwork codegen. CONTRACT=<path> sets the file"
  task contract: :environment do
    finish.call(tools.call.contract(ENV.fetch("CONTRACT", "ledger-contract.json")))
  end

  desc "List the streams of a category: ledger:streams[account]"
  task :streams, [:category] => :environment do |_task, args|
    finish.call(tools.call.streams(args.fetch(:category)))
  end

  desc "Print the messages of a stream or a category as JSON lines: ledger:read[account-1,0,100]"
  task :read, %i[name position limit] => :environment do |_task, args|
    finish.call(tools.call.read(args.fetch(:name), position: args[:position], limit: args[:limit]))
  end

  desc "Print the entity after each message of a stream as JSON lines: ledger:replay[account-1]"
  task :replay, [:stream] => :environment do |_task, args|
    finish.call(tools.call.replay(args.fetch(:stream)))
  end

  desc "Move the consumers with a name back to the start. Stop the hosts first: ledger:rewind[account_balances], " \
       "or one member of a group: ledger:rewind[account_balances,0,2]"
  task :rewind, %i[name group_member group_size] => :environment do |_task, args|
    group = args.to_h.slice(:group_member, :group_size).transform_values { |value| Integer(value) }
    abort "ledger: give the member and the size of the group together: ledger:rewind[account_balances,0,2]" if group.size == 1
    finish.call(tools.call.rewind(args.fetch(:name), host: Ledger::Rails::Host.new(**group)))
  end

  namespace :snapshots do
    desc "Make the store ignore the snapshots of a category, or of one entity: ledger:snapshots:drop[account,1]"
    task :drop, %i[category id] => :environment do |_task, args|
      finish.call(tools.call.drop_snapshots(args.fetch(:category), args[:id]))
    end
  end

  desc "Run the store conformance suite on the database. It writes test streams: CONFIRM=yes"
  task conformance: :environment do
    unless ENV["CONFIRM"] == "yes"
      warn "ledger: the suite writes streams in new test categories. Use a test database, and set CONFIRM=yes"
      exit 1
    end
    finish.call(tools.call.conformance)
  end
end
