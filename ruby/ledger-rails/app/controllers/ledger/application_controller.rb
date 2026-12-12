# frozen_string_literal: true

module Ledger
  # The base of the Ledger routes. The answers are JSON.
  class ApplicationController < ActionController::API
    private

    def ledger_user
      return @ledger_user if defined?(@ledger_user)

      @ledger_user = Ledger::Rails.config.current_user.call(self)
    end

    def not_found = render(json: { errors: [{ status: "404", code: "not-found", title: "Not found" }] }, status: 404)

    def forbidden = render(json: { errors: [{ status: "403", code: "forbidden", title: "Not allowed" }] }, status: 403)
  end
end
