# frozen_string_literal: true

# Event sourcing for Rails: commands, events, entities, projections and consumers.
module Ledger
  # Finds the class of a message type. Each message class registers its type when it declares it.
  class Registry
    def initialize
      @types = {}
    end

    def register(type, klass)
      existing = @types[type]
      if existing && existing.name != klass.name
        raise ConfigurationError, "The type #{type} is already registered by #{existing.name}"
      end

      @types[type] = klass
    end

    def find(type) = @types[type]

    def fetch(type)
      @types.fetch(type) { raise UnknownMessageType, "No message class has the type #{type}" }
    end
  end

  class << self
    def registry = @registry ||= Registry.new
  end
end
