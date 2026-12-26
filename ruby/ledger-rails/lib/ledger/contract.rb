# frozen_string_literal: true

module Ledger
  # Builds ledger-contract.json (conformance/contract.schema.json) from the classes of a runtime.
  class Contract
    FORMAT = 1

    def initialize(runtime, server: "ledger-rails #{VERSION}")
      @runtime = runtime
      @server = server
    end

    def to_h
      {
        "format" => FORMAT,
        "server" => @server,
        "commands" => @runtime.command_classes.map { |command_class| command(command_class) },
        "events" => event_classes.map { |event_class| event(event_class) },
        "presenters" => @runtime.presenters.values.map { |presenter| presenter_entry(presenter) },
        "topics" => { "command" => "ledger.command.{id}", "entity" => "ledger.entity.{streamName}" }
      }
    end

    def to_json(*) = JSON.pretty_generate(to_h)

    private

    def command(command_class)
      entry = {
        "type" => command_class.type,
        "category" => command_class.category,
        "idField" => Casing.camelize(command_class.id_field),
        "mode" => command_class.mode.to_s,
        "fields" => command_class.contract_fields,
        "schema" => command_class.json_schema,
        "rejections" => rejections(command_class)
      }
      entry["title"] = command_class.title if command_class.title
      entry["entityFrom"] = command_class.entity_from if command_class.entity_from
      if (reservation = command_class.reservation)
        entry["reservation"] = { "category" => reservation.category, "field" => Casing.camelize(reservation.field) }
      end
      entry
    end

    def rejections(command_class)
      command_class.rejections.map { |entry| { "event" => entry[:event].type, "reasons" => entry[:reasons] } }
    end

    def event_classes
      projected = @runtime.handlers.flat_map { |handler| handler.projection.event_classes }
      rejected = @runtime.command_classes.flat_map { |command_class| command_class.rejections.map { |r| r[:event] } }
      (projected + rejected).uniq
    end

    def event(event_class)
      { "type" => event_class.type, "schemaVersion" => event_class.schema_version,
        "fields" => event_class.contract_fields, "schema" => event_class.json_schema }
    end

    def presenter_entry(presenter)
      { "name" => presenter.name, "category" => presenter.category, "fields" => presenter.contract_fields }
    end
  end
end
