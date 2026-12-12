# frozen_string_literal: true

module Ledger
  # A presenter of one entity, with the version of the entity stream.
  class PresentersController < ApplicationController
    def show
      runtime = Ledger::Rails.runtime
      presenter = runtime.presenters[params[:name]]
      return not_found unless presenter
      return forbidden unless presenter.allowed?(ledger_user, params[:id])

      entity, version, = runtime.store_for(presenter.category).fetch(params[:id])
      render json: { "name" => presenter.name, "id" => params[:id],
                     "streamName" => StreamName.build(presenter.category, params[:id]),
                     "version" => version&.to_s, "data" => presenter.call(entity, runtime.clock.call) }
    end
  end
end
