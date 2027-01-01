# frozen_string_literal: true

module Ledger
  # The CloudEvents 1.0 form of a message, for other systems (conformance/README.md).
  #
  #   Ledger::CloudEvents.from(message_data, source: "https://example.com/ledger")
  module CloudEvents
    def self.from(message_data, source:)
      {
        "specversion" => "1.0",
        "id" => message_data.id,
        "source" => source,
        "type" => message_data.type,
        "subject" => message_data.stream_name,
        "time" => message_data.time && Utc.from(message_data.time).iso8601(6),
        "datacontenttype" => "application/json",
        "data" => message_data.data,
        **extensions(message_data)
      }.compact
    end

    # The attributes that only Ledger has.
    def self.extensions(message_data)
      metadata = message_data.metadata || {}
      {
        "ledgerposition" => message_data.position&.to_s,
        "ledgerglobalposition" => message_data.global_position&.to_s,
        "ledgercausationid" => metadata["causationMessageId"],
        "ledgercorrelation" => metadata["correlationStreamName"],
        "ledgerschemaversion" => message_data.schema_version == 1 ? nil : message_data.schema_version.to_s
      }
    end
    private_class_method :extensions
  end
end
