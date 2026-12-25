# frozen_string_literal: true

module Ledger
  module Rails
    # The Scribe command class of a Ledger command. The engine makes one for each command of the
    # handlers. The Scribe ID is the message type, and the arguments schema comes from the
    # attributes of the command.
    #
    # Scribe checks the policy, the needs and the arguments. Then `call` sends the command to the
    # runtime. The message ID is the `X-Command-Client-Id` of the request (idempotence check 1).
    # The result of the run is the Ledger result, with the topic and the location.
    class ScribeCommand < ::Scribe::Command
      class_attribute :ledger_command, instance_writer: false

      def self.for(command_class)
        Class.new(self) do
          self.ledger_command = command_class
          id command_class.type
          title command_class.title || command_class.type
          needs(*command_class.needs)
          arguments command_class.arguments_schema
          allowed { |user, context| command_class.allowed?(user, context) }
          command_class.scribe_blocks.each { |block| class_eval(&block) }
        end
      end

      def self.name = "Ledger::Rails::ScribeCommand[#{ledger_command&.type}]"

      def call
        user_id = Rails.user_id(user)
        result = Rails.runtime.send_command(ledger_command.type, data: data, id: Current.client_id,
                                                                 metadata: user_id ? { "userId" => user_id } : {})
        check_replay!(result, user_id) if result.replayed
        Rails.response(result)
      end

      private

      # The data of the message: the arguments, and the entity ID from the context.
      def data
        values = arguments.to_h.deep_stringify_keys
        key = ledger_command.entity_from
        return values unless key

        values.merge(Casing.camelize(ledger_command.id_field) => context[key].to_s)
      end

      # A client ID that names a command of another user, or of another type, gets a 409 with the
      # code bad-header. The user does not get that result. The Node package answers the same.
      def check_replay!(result, user_id)
        command = Rails.runtime.message_store.message_by_id(result.command_id)
        return if command && command.type == ledger_command.type && command.metadata["userId"].to_s == user_id.to_s

        raise ::Scribe::HttpError.one(409, "bad-header", "The client ID names another command",
                                      detail: "Send a new X-Command-Client-Id.",
                                      source: { header: "X-Command-Client-Id" })
      end
    end
  end
end
