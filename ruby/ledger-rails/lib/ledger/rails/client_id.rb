# frozen_string_literal: true

module Ledger
  module Rails
    # Keeps the `X-Command-Client-Id` header of a request in Ledger::Rails::Current. Scribe reads
    # the header too, but it does not give it to the command. A header that is not a UUID is
    # ignored here: Scribe answers 400 for it.
    class ClientId
      HEADER = "HTTP_X_COMMAND_CLIENT_ID"

      def initialize(app)
        @app = app
      end

      def call(env)
        value = env[HEADER].to_s.strip
        Current.client_id = value.downcase if ::Scribe::Headers::UUID.match?(value)
        @app.call(env)
      end
    end
  end
end
