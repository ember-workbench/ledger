# frozen_string_literal: true

module Ledger
  module Rails
    # The host of the app runtime (Ledger::Host): the command consumers, the async views, the
    # processes and the clocks. Each run is in the executor of the app, so code reload works.
    #
    #   bin/rails ledger:consume
    class Host < Ledger::Host
      def initialize(runtime: Rails.runtime, name: "host", group_member: nil, group_size: nil)
        super(runtime, name: name, group_member: group_member, group_size: group_size)
      end

      def run_once
        ::Rails.application.executor.wrap { super }
      end

      def run(interval: Rails.config.poll_interval)
        super
      end
    end
  end
end
