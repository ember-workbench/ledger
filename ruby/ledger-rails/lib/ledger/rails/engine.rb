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

      rake_tasks do
        load File.expand_path("../../tasks/ledger.rake", __dir__)
      end
    end
  end
end
