# frozen_string_literal: true

Ledger::Rails::Engine.routes.draw do
  scope format: false, constraints: { id: %r{[^/]+} } do
    get "commands/:id", to: "commands#show", as: :command
    get "presenters/:name/:id", to: "presenters#show", as: :presenter
  end
end
