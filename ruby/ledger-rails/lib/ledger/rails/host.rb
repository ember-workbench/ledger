# frozen_string_literal: true

module Ledger
  module Rails
    # Runs a consumer on the command streams of each handler category. In async mode, it handles
    # the commands. In direct mode, it finishes the commands that a request did not finish.
    #
    #   bin/rails ledger:consume
    class Host
      attr_reader :runtime, :consumers

      def initialize(runtime: Rails.runtime, name: "host", group_member: nil, group_size: nil)
        @runtime = runtime
        @consumers = runtime.handlers.map(&:category).uniq.map do |category|
          Ledger::Consumer.new(message_store: runtime.message_store, category: "#{category}:command", name: name,
                               group_member: group_member, group_size: group_size)
        end
        @stop = false
      end

      # Reads each category one time. Gives the counts of the outcomes.
      def run_once
        consumers.each_with_object(Hash.new(0)) do |consumer, counts|
          consumer.run_once { |message| runtime.consume_command(message) }.each { |key, value| counts[key] += value }
        end
      end

      # Reads until `stop`. Waits `interval` seconds after a read that gave no messages.
      def run(interval: Rails.config.poll_interval)
        until @stop
          counts = ::Rails.application.executor.wrap { run_once }
          sleep(interval) if counts.values.sum.zero?
        end
      end

      def stop = @stop = true
    end
  end
end
