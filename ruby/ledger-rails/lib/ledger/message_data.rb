# frozen_string_literal: true

module Ledger
  # The stored form of one message (conformance/README.md). `data` and `metadata` have string
  # keys in camelCase.
  MessageData = Struct.new(:id, :type, :stream_name, :position, :global_position, :data, :metadata, :time,
                           keyword_init: true) do
    def initialize(**)
      super
      self.id ||= SecureRandom.uuid
      self.data ||= {}
      self.metadata ||= {}
    end

    def category = StreamName.category(stream_name)

    def schema_version = (metadata["schemaVersion"] || 1).to_i

    def causation_id = metadata["causationMessageId"]
  end
end
