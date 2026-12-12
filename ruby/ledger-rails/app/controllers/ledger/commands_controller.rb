# frozen_string_literal: true

module Ledger
  # The result of a command: pending, accepted or rejected, with the events. Only the user who
  # sent the command can read it. Another command ID gives 404, so the answer does not tell
  # which IDs exist.
  class CommandsController < ApplicationController
    def show
      return not_found unless Ledger::Rails.command_allowed?(ledger_user, params[:id])

      render json: Ledger::Rails.response(Ledger::Rails.runtime.result(params[:id]))
    end
  end
end
