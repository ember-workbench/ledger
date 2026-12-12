# frozen_string_literal: true

module Ledger
  # Publishes results and entity changes on topics. The Dovetail publisher sends them to the
  # Ember app. The topics are `ledger.command.<id>` and `ledger.entity.<stream name>`.
  module Publisher
    def self.command_topic(id) = "ledger.command.#{id}"

    def self.entity_topic(stream_name) = "ledger.entity.#{stream_name}"

    # Publishes nothing.
    class Null
      def publish(_topic, _payload) = nil
    end

    # Keeps each publication in a list. For tests.
    class Memory
      attr_reader :publications

      def initialize
        @publications = []
        @lock = Mutex.new
      end

      def publish(topic, payload)
        @lock.synchronize { @publications << [topic, payload] }
      end

      def on(topic) = @lock.synchronize { @publications.select { |(name, _)| name == topic }.map(&:last) }
    end
  end
end
