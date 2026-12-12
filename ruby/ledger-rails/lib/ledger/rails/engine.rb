# frozen_string_literal: true

module Ledger
  module Rails
    # Mount it in the host routes: `mount Ledger::Rails::Engine => "/ledger"`.
    class Engine < ::Rails::Engine
      isolate_namespace Ledger

      initializer "ledger.client_id" do |app|
        app.middleware.use Ledger::Rails::ClientId
      end

      config.to_prepare do
        Ledger::Rails.reset!
        Ledger::Rails.register_scribe_commands
      end

      # Rails loads lib/tasks/ledger.rake of the engine. Do not load it here: each task would run
      # two times.
    end
  end
end
