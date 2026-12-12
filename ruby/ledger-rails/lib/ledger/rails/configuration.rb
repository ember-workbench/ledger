# frozen_string_literal: true

module Ledger
  module Rails
    # The settings of the host app.
    class Configuration
      # The handler classes, or their names. Names load on use, so code reload works.
      attr_accessor :handlers
      # The presenters, or the names of the constants that hold them.
      attr_accessor :presenters
      # The view, process and clock classes, or their names.
      attr_accessor :views, :processes, :clocks
      # The message store, or a proc that makes it. The default is the SQL table of the app
      # database.
      attr_accessor :store
      # Publishes the topics. Ledger::Rails::DovetailPublisher sends them to Dovetail.
      attr_accessor :publisher
      # The current user of a request: a proc of the controller. The default is Scribe's.
      attr_accessor :current_user
      # The ID of a user, as a string. The default is Scribe's.
      attr_accessor :user_id
      # The path where the engine is mounted.
      attr_accessor :mount_path
      # The handler runs again after a version conflict, up to this count of attempts.
      attr_accessor :max_attempts
      # The consumer host: the time between two reads when a read gave no messages.
      attr_accessor :poll_interval
      # The policy of the inspect routes: a proc of the user. The default allows no user. The
      # routes show each message and entity, so allow only admins.
      attr_accessor :inspect_allowed
      # The clock of the runtime: a proc that gives the time. The default is the system clock.
      # The time of a command comes from it.
      attr_accessor :clock

      def initialize
        @handlers = []
        @presenters = []
        @views = []
        @processes = []
        @clocks = []
        @store = -> { Ledger::Stores::ActiveRecord.new }
        @publisher = Ledger::Publisher::Null.new
        @current_user = ->(controller) { ::Scribe.config.current_user.call(controller) }
        @user_id = ->(user) { ::Scribe.config.user_id.call(user) }
        @mount_path = "/ledger"
        @max_attempts = 3
        @poll_interval = 0.1
        @inspect_allowed = ->(_user) { false }
        @clock = nil
      end

      def handler_classes = constants(handlers)

      def view_classes = constants(views)

      def process_classes = constants(processes)

      def clock_classes = constants(clocks)

      def presenter_objects
        Array(presenters).map { |presenter| presenter.is_a?(String) ? presenter.constantize : presenter }
      end

      def message_store = store.respond_to?(:call) ? store.call : store

      private

      def constants(list) = Array(list).map { |item| item.is_a?(String) ? item.constantize : item }
    end
  end
end
