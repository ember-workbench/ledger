# frozen_string_literal: true

module Ledger
  module Rails
    # Publishes after the transaction of the write commits. A client that gets a topic message
    # can then read the result. The write has committed then, so a failure of the publisher must
    # not fail the request: this class logs it, as the runtime does.
    class AfterCommitPublisher
      attr_reader :publisher

      def initialize(publisher)
        @publisher = publisher
      end

      def publish(topic, payload)
        ::ActiveRecord.after_all_transactions_commit do
          publisher.publish(topic, payload)
        rescue StandardError => e
          warn "[ledger] publish failed: #{e.message}"
        end
      end
    end

    # Publishes the Ledger topics as Dovetail rooms. Each message is a JSON:API document:
    #
    #   ledger.command.<id>        { type: "ledger-command-results", id: <command id>, attributes: <result> }
    #   ledger.entity.<stream>     { type: "ledger-entity-changes", id: <stream name>, attributes: { stream, version } }
    #
    # Add Ledger::Rails.authorize_topic to the `authorize` hook of Dovetail.
    class DovetailPublisher
      COMMAND_TYPE = "ledger-command-results"
      ENTITY_TYPE = "ledger-entity-changes"

      def initialize(server: -> { ::Dovetail::Rails.server })
        @server = server
      end

      def publish(topic, payload)
        command_prefix = Ledger::Publisher.command_topic("")
        type, id = if topic.start_with?(command_prefix)
                     [COMMAND_TYPE, topic.delete_prefix(command_prefix)]
                   else
                     [ENTITY_TYPE, topic.delete_prefix(Ledger::Publisher.entity_topic(""))]
                   end
        server.publish(topic, { "data" => { "type" => type, "id" => id, "attributes" => payload } })
      end

      private

      def server = @server.respond_to?(:call) ? @server.call : @server
    end
  end
end
