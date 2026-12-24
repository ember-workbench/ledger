# frozen_string_literal: true

module Ledger
  # The CloudEvents 1.0 form of a message, for other systems (conformance/README.md).
  #
  #   Ledger::CloudEvents.from(message_data, source: "https://example.com/ledger")
  module CloudEvents
    def self.from(message_data, source:)
      metadata = message_data.metadata || {}
      event = {
        "specversion" => "1.0",
        "id" => message_data.id,
        "source" => source,
        "type" => message_data.type,
        "subject" => message_data.stream_name,
        "time" => message_data.time && Utc.from(message_data.time).iso8601(6),
        "datacontenttype" => "application/json",
        "data" => message_data.data,
        "ledgerposition" => message_data.position&.to_s,
        "ledgerglobalposition" => message_data.global_position&.to_s,
        "ledgercausationid" => metadata["causationMessageId"],
        "ledgercorrelation" => metadata["correlationStreamName"]
      }
      event["ledgerschemaversion"] = message_data.schema_version.to_s if message_data.schema_version != 1
      event.compact
    end
  end
end
