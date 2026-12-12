# frozen_string_literal: true

module Ledger
  # The routes of <LedgerInspector>: the streams of a category, and the messages of a stream with
  # the entity after each message. The `inspect_allowed` policy decides.
  class InspectController < ApplicationController
    before_action { forbidden unless Ledger::Rails.config.inspect_allowed.call(ledger_user) }

    def category
      render json: { "category" => params[:id], "streams" => inspector.streams(params[:id]) }
    end

    def stream
      name = params[:id]
      return not_found unless name.include?("-")

      limit = params[:limit].present? ? Integer(params[:limit]).clamp(1, 1000) : 100
      messages = inspector.read(name, position: params[:position].presence && Integer(params[:position]), limit: limit)
      render json: { "streamName" => name, "messages" => messages, "entities" => entities(name) }
    rescue ArgumentError
      render json: { errors: [{ status: "400", code: "bad-request", title: "Not a number" }] }, status: 400
    end

    private

    def inspector = Inspector.new(Ledger::Rails.runtime)

    # The replay, when the stream is the stream of an entity of a handler.
    def entities(name)
      category = StreamName.category(name)
      return nil unless Ledger::Rails.runtime.handlers.any? { |handler| handler.category == category }

      inspector.replay(name)
    end
  end
end
