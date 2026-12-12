# frozen_string_literal: true

module Ledger
  module Rails
    # The state of one request. Rails resets it after each request and job.
    class Current < ActiveSupport::CurrentAttributes
      # The `X-Command-Client-Id` of the request. It becomes the message ID of the command.
      attribute :client_id
    end
  end
end
