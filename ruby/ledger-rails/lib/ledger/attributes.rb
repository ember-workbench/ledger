# frozen_string_literal: true

module Ledger
  # Typed attributes for messages, entities and values. An attribute has a snake_case name in
  # Ruby and a camelCase key in the stored form.
  #
  #   class Lot
  #     include Ledger::Attributes
  #     attribute :id, :string
  #     attribute :points, :integer, default: 0
  #     attribute :expires_time, :time
  #   end
  #
  # The types are :string, :integer, :number, :boolean, :time, :date and :json, or a class that
  # includes Ledger::Attributes (a nested value). `array: true` makes a list of the type.
  module Attributes
    TYPES = %i[string integer number boolean time date json].freeze

    Attribute = Struct.new(:name, :key, :type, :array, :default, :required, :enum, keyword_init: true) do
      def default_value
        Attributes.deep_copy(default.respond_to?(:call) ? default.call : default)
      end

      def dump(value)
        return nil if value.nil?
        return value.map { |item| dump_one(item) } if array

        dump_one(value)
      end

      def load(value)
        return nil if value.nil?
        return Array(value).map { |item| load_one(item) } if array

        load_one(value)
      end

      def json_type
        return "array" if array
        return "object" if type.is_a?(Class)

        { string: "string", integer: "integer", number: "number", boolean: "boolean", time: "time", date: "date",
          json: "json" }.fetch(type)
      end

      private

      def dump_one(value)
        case type
        when :time then value.is_a?(String) ? value : value.utc.iso8601(6)
        when :date then value.is_a?(String) ? value : value.iso8601
        when :integer then Integer(value)
        when Class then value.respond_to?(:to_data) ? value.to_data : value
        else value
        end
      end

      def load_one(value)
        case type
        when :time then value.is_a?(String) ? Time.iso8601(value).utc : value
        when :date then value.is_a?(String) ? Date.iso8601(value) : value
        when :integer then value.is_a?(String) ? Integer(value) : value
        when Class then value.is_a?(Hash) ? type.from_data(value) : value
        else value
        end
      end
    end

    # A copy of a value and of the values in it.
    def self.deep_copy(value)
      case value
      when Hash then value.to_h { |key, item| [key, deep_copy(item)] }
      when Array then value.map { |item| deep_copy(item) }
      when String then value.dup
      when Attributes then value.class.from_data(deep_copy(value.to_data))
      else value
      end
    end

    def self.included(base)
      base.extend(ClassMethods)
    end

    module ClassMethods
      def attributes
        @attributes ||= superclass.respond_to?(:attributes) ? superclass.attributes.dup : {}
      end

      def attribute(name, type = :json, array: false, default: nil, required: false, enum: nil)
        unless TYPES.include?(type) || type.is_a?(Class)
          raise ConfigurationError, "#{self.name}: the type of #{name} is not known: #{type.inspect}"
        end

        name = name.to_sym
        attributes[name] = Attribute.new(name: name, key: Casing.camelize(name), type: type, array: array,
                                         default: default, required: required, enum: enum)
        attr_accessor name
      end

      # Builds an instance from the stored form. Keys that no attribute has are ignored (a weak
      # schema reader).
      def from_data(data)
        instance = allocate
        instance.send(:assign_defaults)
        data ||= {}
        attributes.each_value do |attribute|
          next unless data.key?(attribute.key)

          instance.public_send("#{attribute.name}=", attribute.load(data[attribute.key]))
        end
        instance
      end

      # The JSON Schema of the stored form.
      def json_schema
        properties = attributes.values.to_h { |attribute| [attribute.key, Attributes.schema_for(attribute)] }
        required = attributes.values.select(&:required).map(&:key)
        { "type" => "object", "properties" => properties, "required" => required }
      end

      # The fields for the contract.
      def contract_fields
        attributes.values.map do |attribute|
          field = { "name" => attribute.key, "type" => attribute.json_type }
          field["of"] = attribute.type.respond_to?(:name) ? attribute.type.name.to_s.split("::").last : attribute.type.to_s if attribute.array || attribute.type.is_a?(Class)
          field["required"] = true if attribute.required
          field["enum"] = attribute.enum.map(&:to_s) if attribute.enum
          field
        end
      end
    end

    def self.schema_for(attribute)
      one = case attribute.type
            when :string then { "type" => "string" }
            when :integer then { "type" => "integer" }
            when :number then { "type" => "number" }
            when :boolean then { "type" => "boolean" }
            when :time then { "type" => "string", "format" => "date-time" }
            when :date then { "type" => "string", "format" => "date" }
            when Class then attribute.type.respond_to?(:json_schema) ? attribute.type.json_schema : { "type" => "object" }
            else {}
            end
      one = one.merge("enum" => attribute.enum.map(&:to_s)) if attribute.enum
      attribute.array ? { "type" => "array", "items" => one } : one
    end

    def initialize(**values)
      assign_defaults
      values.each do |name, value|
        unless self.class.attributes.key?(name.to_sym)
          raise ArgumentError, "#{self.class.name} has no attribute #{name}"
        end

        public_send("#{name}=", value)
      end
    end

    # The stored form: a hash with camelCase string keys.
    def to_data
      self.class.attributes.each_value.to_h do |attribute|
        [attribute.key, attribute.dump(public_send(attribute.name))]
      end
    end

    def ==(other)
      other.class == self.class && other.to_data == to_data
    end
    alias eql? ==

    def hash = [self.class, to_data].hash

    private

    def assign_defaults
      self.class.attributes.each_value do |attribute|
        instance_variable_set("@#{attribute.name}", attribute.default_value)
      end
    end
  end
end
