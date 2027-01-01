# frozen_string_literal: true

module Ledger
  # The commands of the CLI, for a runtime. The rake tasks use it. Each method writes to `out`
  # and gives the exit status: 0, or 1 when a step failed.
  #
  #   Ledger::Tools.new(runtime).streams("account")
  class Tools
    def initialize(runtime, out: $stdout)
      @runtime = runtime
      @out = out
      @inspector = Inspector.new(runtime)
    end

    # A table of the streams of a category: name, version, the type and time of the last message.
    def streams(category)
      rows = @inspector.streams(category).map { |row| row.values_at("streamName", "version", "type", "time") }
      table(["stream", "version", "last type", "last time"], rows)
      0
    end

    # The messages of a stream, or of a category, as one JSON object on each line.
    def read(name, position: nil, limit: 100)
      @inspector.read(name, position: position && Integer(position), limit: Integer(limit || 100)).each do |message|
        @out.puts JSON.generate(message)
      end
      0
    end

    # The entity after each message of a stream, as one JSON object on each line.
    def replay(stream_name)
      @inspector.replay(stream_name).each { |row| @out.puts JSON.generate(row) }
      0
    end

    def drop_snapshots(category, id = nil)
      count = @inspector.drop_snapshots(category, id)
      @out.puts "ledger: dropped the snapshots of #{count} #{count == 1 ? 'entity' : 'entities'}"
      0
    end

    def rebuild(view_name)
      count = @runtime.rebuild_view(view_name)
      @out.puts "ledger: #{count} #{count == 1 ? "event" : "events"} applied to #{view_name}"
      0
    end

    # Moves the consumers with the name back to the start: each member of a group, or one member when
    # the host is that member. Stop the hosts first: a host that runs keeps its position in memory,
    # and writes it again.
    def rewind(name, host: Host.new(@runtime))
      host.rewind(name)
      consumer = host.consumers.first.first
      only = " (only member #{consumer.group_member || 0} of #{consumer.group_size})" if (consumer.group_size || 1) > 1
      @out.puts "ledger: the consumers named #{name} start again from the first message#{only}"
      0
    end

    def contract(path)
      File.write(path, "#{Contract.new(@runtime).to_json}\n")
      @out.puts "ledger: wrote #{path}"
      0
    end

    # Runs the store conformance suite on the message store of the runtime. The suite writes
    # streams in new categories (test<hex>), so use a test database.
    def conformance
      require_relative "conformance"
      runner = Conformance::StoreRunner.new(@runtime.message_store)
      counts = Hash.new(0)
      runner.cases.each do |kase|
        counts[conformance_case(runner, kase)] += 1
      end
      @out.puts "ledger: #{counts[:passed]} passed, #{counts[:failed]} failed, #{counts[:skipped]} skipped"
      counts[:failed].zero? ? 0 : 1
    end

    private

    def conformance_case(runner, kase)
      unless runner.supported?(kase)
        @out.puts "skip #{kase['name']} (the store does not have #{Array(kase['capabilities']).join(', ')})"
        return :skipped
      end
      runner.run(kase)
      @out.puts "ok   #{kase['name']}"
      :passed
    rescue StandardError => e
      @out.puts "FAIL #{kase['name']}: #{e.message}"
      :failed
    end

    def table(headers, rows)
      rows = rows.map { |row| row.map(&:to_s) }
      widths = headers.each_index.map { |index| ([headers[index]] + rows.map { |row| row[index] }).map(&:length).max }
      ([headers] + rows).each do |row|
        @out.puts row.each_with_index.map { |cell, index| cell.ljust(widths[index]) }.join("  ").rstrip
      end
    end
  end
end
