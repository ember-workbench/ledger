# frozen_string_literal: true

require "yaml"
require_relative "../ledger"

module Ledger
  # The runners of the conformance suites (conformance/README.md).
  module Conformance
    # A step did not give the expected value.
    class Failure < StandardError; end

    # The folder of the YAML suites: in the repo, or in the gem.
    def self.root
      candidates = [
        ENV.fetch("LEDGER_CONFORMANCE", nil),
        File.expand_path("../../../../conformance", __dir__),
        File.expand_path("../../conformance", __dir__)
      ].compact
      candidates.find { |path| File.directory?(File.join(path, "store")) } ||
        raise(ConfigurationError, "The conformance suites were not found. Set LEDGER_CONFORMANCE.")
    end

    def self.load_cases(suite)
      Dir[File.join(root, suite, "*.yaml")].sort.flat_map { |file| YAML.load_file(file).fetch("cases") }
    end

    # Replaces $cat.<name>, $id.<name> and $n in each string of a value.
    module Placeholders
      TOKEN = /\$(cat|id)\.([a-z0-9_]+)/

      def self.substitute(value, vars, index = nil)
        case value
        when String
          text = index.nil? ? value : value.gsub(/\$n(?![a-z])/, index.to_s)
          text.gsub(TOKEN) do
            kind = Regexp.last_match(1)
            name = Regexp.last_match(2)
            vars[[kind, name]] ||= kind == "cat" ? "test#{SecureRandom.hex(5)}" : SecureRandom.uuid
          end
        when Array then value.map { |item| substitute(item, vars, index) }
        when Hash then value.to_h { |key, item| [key, substitute(item, vars, index)] }
        else value
        end
      end
    end

    # Partial matching: each key of an expected object must match. Lists must have equal lengths.
    module Matching
      def self.mismatch(expected, actual, path = "value")
        case expected
        when Hash then object_mismatch(expected, actual, path)
        when Array then list_mismatch(expected, actual, path)
        else expected == actual ? nil : "#{path}: expected #{expected.inspect}, got #{actual.inspect}"
        end
      end

      def self.object_mismatch(expected, actual, path)
        return "#{path}: expected an object, got #{actual.inspect}" unless actual.is_a?(Hash)

        expected.each do |key, value|
          problem = mismatch(value, actual[key.to_s], "#{path}.#{key}")
          return problem if problem
        end
        nil
      end

      def self.list_mismatch(expected, actual, path)
        return "#{path}: expected a list, got #{actual.inspect}" unless actual.is_a?(Array)
        return "#{path}: expected #{expected.size} items, got #{actual.size}: #{actual.inspect}" if expected.size != actual.size

        expected.each_with_index do |value, index|
          problem = mismatch(value, actual[index], "#{path}[#{index}]")
          return problem if problem
        end
        nil
      end
      private_class_method :object_mismatch, :list_mismatch

      def self.check!(expected, actual, label)
        problem = mismatch(expected, actual, label)
        raise Failure, problem if problem
      end
    end

    def self.message_hash(message)
      return nil if message.nil?

      { "id" => message.id, "type" => message.type, "stream_name" => message.stream_name,
        "position" => message.position, "global_position" => message.global_position,
        "data" => message.data, "metadata" => message.metadata, "time" => message.time }
    end
  end
end

require_relative "conformance/store_runner"
require_relative "conformance/runtime_runner"
