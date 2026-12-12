# frozen_string_literal: true

namespace :ledger do
  desc "Run the consumers (commands, async views, processes) and the clocks until the process stops"
  task consume: :environment do
    host = Ledger::Rails::Host.new
    %w[INT TERM].each { |signal| trap(signal) { host.stop } }
    host.run
  end

  desc "Clear a view and apply each event again: ledger:rebuild[account_balances]"
  task :rebuild, [:name] => :environment do |_task, args|
    count = Ledger::Rails.runtime.rebuild_view(args.fetch(:name))
    puts "ledger: #{count} events applied to #{args[:name]}"
  end

  desc "Write ledger-contract.json, for Millwork codegen. CONTRACT=<path> sets the file"
  task contract: :environment do
    path = ENV.fetch("CONTRACT", "ledger-contract.json")
    File.write(path, "#{Ledger::Contract.new(Ledger::Rails.runtime).to_json}\n")
    puts "Wrote #{path}"
  end
end
