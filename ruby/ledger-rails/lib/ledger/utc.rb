# frozen_string_literal: true

module Ledger
  # Times in UTC. A time with no offset is in UTC already, whatever the zone of the server.
  module Utc
    NO_OFFSET = /\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?\z/

    # A new time in UTC, from a time or from ISO 8601 text. It does not change the given time.
    def self.from(value)
      return value.getutc unless value.is_a?(String)

      Time.iso8601(NO_OFFSET.match?(value) ? "#{value}Z" : value).getutc
    end
  end
end
