# frozen_string_literal: true

module Ledger
  # A view: a table of the app that events change. One `apply` block for each event type.
  #
  #   class AccountBalances < Ledger::View
  #     view_name :account_balances
  #     reads :account
  #     mode :inline
  #
  #     apply Deposited do |deposited|
  #       row = Balance.find_by!(account_id: deposited.account_id)
  #       next if row.version >= deposited.position
  #
  #       row.update!(balance: row.balance + deposited.amount, version: deposited.position)
  #     end
  #
  #     def self.clear = Balance.delete_all
  #   end
  #
  # An inline view writes in the transaction of the events. An async view (the default) writes in
  # a consumer of the host, named after the view.
  #
  # A view can get an event two times: after a restart of its consumer, or after a rewind. Keep
  # the position of the last event of each stream in the row, and ignore an event at or before it.
  class View
    MODES = %i[inline async].freeze

    class << self
      # The name of the view: the name of its consumer, and the key of a rebuild.
      def view_name(value = nil)
        @view_name = value.to_s if value
        @view_name || raise(ConfigurationError, "#{name} has no view_name")
      end

      # The categories of the entity streams that the view reads.
      def reads(*categories)
        @reads = (reads + categories.flatten.map { |category| Casing.camelize(category) }).uniq unless categories.empty?
        @reads || []
      end

      # :inline or :async (the default).
      def mode(value = nil)
        if value
          raise ConfigurationError, "The mode of a view is :inline or :async" unless MODES.include?(value.to_sym)

          @mode = value.to_sym
        end
        @mode || :async
      end

      def inline? = mode == :inline

      def apply(event_class, &block)
        appliers[event_class.type] = [event_class, block]
      end

      def appliers = @appliers ||= {}

      def reads?(category) = reads.include?(category)

      # Removes each row. A rebuild calls it first.
      def clear
        raise ConfigurationError, "#{name} has no clear method, so it cannot be rebuilt"
      end
    end

    attr_reader :runtime

    def initialize(runtime)
      @runtime = runtime
    end

    # Applies one message of the stored form. Gives true when an `apply` block ran.
    def call(message_data)
      event_class, block = self.class.appliers[message_data.type]
      return false unless block

      instance_exec(event_class.build(message_data), &block)
      true
    end
  end
end
