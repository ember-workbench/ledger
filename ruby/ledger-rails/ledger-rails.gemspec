# frozen_string_literal: true

require_relative "lib/ledger/version"

Gem::Specification.new do |spec|
  spec.name = "ledger-rails"
  spec.version = Ledger::VERSION
  spec.authors = ["Joe Gaudet"]
  spec.summary = "Event sourcing for Rails, in the Ember Workbench family."
  spec.description = "Commands, events, entities, projections, snapshots and consumers in the style of the " \
                     "Eventide Project. Ledger stores messages in a SQL table through Active Record, and " \
                     "Scribe commands send them from an Ember client."
  spec.homepage = "https://ember-workbench.dev"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.2"
  spec.metadata["rubygems_mfa_required"] = "true"

  spec.files = Dir["lib/**/*.{rb,rake}", "app/**/*.rb", "config/**/*.rb", "conformance/**/*", "README.md", "LICENSE"]
  spec.require_paths = ["lib"]

  spec.add_dependency "activerecord", ">= 7.2"
  spec.add_dependency "railties", ">= 7.2"
  spec.add_dependency "scribe-rails", "~> 1.0"
end
