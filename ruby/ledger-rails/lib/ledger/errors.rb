# frozen_string_literal: true

module Ledger
  class Error < StandardError; end

  # A write gave an expected version that is not the version of the stream.
  class ExpectedVersionError < Error; end

  # A write had a message ID that is already in the message store.
  class DuplicateMessageIdError < Error; end

  # No class is registered for a message type.
  class UnknownMessageType < Error; end

  # A class or the runtime is not set up correctly.
  class ConfigurationError < Error; end
end
