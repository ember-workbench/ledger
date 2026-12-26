# frozen_string_literal: true

require "rails"
require "active_record"
require "action_controller"
require "scribe-rails"
require "ledger"
require "ledger/stores/active_record"

module Ledger
  # The Rails engine of Ledger. Commands run through Scribe's command server. The engine adds:
  #
  #   GET /ledger/commands/:id              the result of a command (the Location of a command)
  #   GET /ledger/presenters/:name/:id      a presenter of an entity
  #
  # and the Dovetail topics `ledger.command.<id>` and `ledger.entity.<stream name>`.
  #
  #   # config/initializers/ledger.rb
  #   Ledger::Rails.configure do |config|
  #     config.handlers = ["Points::AccountHandler"]
  #     config.presenters = ["Points::PRESENTER"]
  #     config.publisher = Ledger::Rails::DovetailPublisher.new
  #   end
  #
  #   # config/routes.rb
  #   mount Scribe::Rails::Engine => "/scribe"
  #   mount Ledger::Rails::Engine => "/ledger"
  module Rails
    class << self
      def config = @config ||= Configuration.new

      def configure
        yield config
        reset!
      end

      # The runtime of the app. The engine makes a new one after each code reload.
      def runtime
        @runtime ||= Ledger::Runtime.new(
          message_store: config.message_store,
          handlers: config.handler_classes,
          presenters: config.presenter_objects,
          views: config.view_classes,
          processes: config.process_classes,
          clocks: config.clock_classes,
          publisher: AfterCommitPublisher.new(config.publisher),
          max_attempts: config.max_attempts,
          **(config.clock ? { clock: config.clock } : {})
        )
      end

      def reset!
        @runtime = nil
        @scribe_commands = nil
      end

      # One Scribe command class for each command of the handlers.
      def scribe_commands
        @scribe_commands ||= runtime.command_classes.map { |command_class| ScribeCommand.for(command_class) }
      end

      # Adds the Scribe command classes to Scribe's list, in place of the ones of the last load.
      def register_scribe_commands
        others = Array(::Scribe.config.commands).reject do |command|
          command.is_a?(Class) && command < ScribeCommand
        end
        ::Scribe.config.commands = others + scribe_commands
      end

      def user_id(user) = user && config.user_id.call(user)

      # The path of the result of a command.
      def location(command_id) = "#{config.mount_path}/commands/#{command_id}"

      # The body of a run: the result, the topic and the location.
      def response(result)
        result.as_json.merge("topic" => Ledger::Publisher.command_topic(result.command_id),
                             "location" => location(result.command_id))
      end

      # True when the user sent the command. A user with no ID did not send one: a command of a
      # process or of a clock has no user.
      def command_allowed?(user, command_id)
        sent_by?(runtime.message_store.message_by_id(command_id), user_id(user))
      end

      # True when the command has a user, and `id` is the ID of that user.
      def sent_by?(command, id)
        !command.nil? && !id.to_s.empty? && command.metadata["userId"].to_s == id.to_s
      end

      # True when a presenter of the category of the stream allows the user.
      def entity_allowed?(user, stream_name)
        category = StreamName.category(stream_name)
        id = StreamName.id(stream_name)
        runtime.presenters.values.any? { |presenter| presenter.category == category && presenter.allowed?(user, id) }
      end

      # The policy of the Ledger topics, for the `authorize` hook of Dovetail. Gives nil for a
      # room that is not a Ledger topic.
      #
      #   config.authorize = lambda do |user, room, action|
      #     ledger = Ledger::Rails.authorize_topic(user, room, action)
      #     ledger.nil? ? user.can?(action, room) : ledger
      #   end
      def authorize_topic(user, room, action = "join")
        command_prefix = Ledger::Publisher.command_topic("")
        entity_prefix = Ledger::Publisher.entity_topic("")
        return nil unless room.start_with?(command_prefix) || room.start_with?(entity_prefix)
        return false unless action.to_s == "join" # The server writes the topics. A client only reads them.

        if room.start_with?(command_prefix)
          command_allowed?(user, room.delete_prefix(command_prefix))
        else
          entity_allowed?(user, room.delete_prefix(entity_prefix))
        end
      end
    end
  end
end

require "ledger/rails/configuration"
require "ledger/rails/current"
require "ledger/rails/client_id"
require "ledger/rails/publishers"
require "ledger/rails/scribe_command"
require "ledger/rails/host"
require "ledger/rails/engine"
