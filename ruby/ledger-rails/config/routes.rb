# frozen_string_literal: true

Ledger::Rails::Engine.routes.draw do
  scope format: false, constraints: { id: %r{[^/]+} } do
    get "commands/:id", to: "commands#show", as: :command
    get "presenters/:name/:id", to: "presenters#show", as: :presenter
    get "inspect/categories/:id", to: "inspect#category", as: :inspect_category
    get "inspect/streams/:id", to: "inspect#stream", as: :inspect_stream
  end
end
