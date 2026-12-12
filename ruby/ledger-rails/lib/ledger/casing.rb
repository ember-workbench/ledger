# frozen_string_literal: true

module Ledger
  # The stored form uses camelCase keys. Ruby code uses snake_case names.
  module Casing
    module_function

    def camelize(name)
      head, *rest = name.to_s.split("_")
      ([head] + rest.map(&:capitalize)).join
    end

    def underscore(name)
      name.to_s.gsub(/([a-z\d])([A-Z])/, '\1_\2').downcase
    end
  end
end
