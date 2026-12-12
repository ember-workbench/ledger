# frozen_string_literal: true

module Ledger
  # The result of one command.
  #
  # status: :accepted, :rejected, :pending (not handled yet) or :unfinished (direct mode: the
  # handling did not finish in the request; a consumer finishes it).
  Result = Struct.new(:command_id, :status, :events, :reason, :replayed, :attempts, keyword_init: true) do
    def initialize(**)
      super
      self.events ||= []
      self.replayed ||= false
      self.attempts ||= 0
    end

    def accepted? = status == :accepted
    def rejected? = status == :rejected
    def pending? = status == :pending
    def unfinished? = status == :unfinished

    # The handling finished, with an acceptance or a rejection.
    def finished? = accepted? || rejected?

    def with(**values) = self.class.new(**to_h, **values)

    # The form for the wire and for topics: camelCase keys, positions as strings.
    def as_json
      {
        "commandId" => command_id,
        "status" => status.to_s,
        "reason" => reason,
        "replayed" => replayed,
        "events" => events.map do |event|
          { "id" => event.id, "type" => event.type, "streamName" => event.stream_name,
            "position" => event.position.to_s, "globalPosition" => event.global_position.to_s, "data" => event.data }
        end
      }.compact
    end
  end
end
