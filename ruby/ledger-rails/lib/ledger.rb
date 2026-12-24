# frozen_string_literal: true

require "json"
require "securerandom"
require "digest"
require "time"
require "date"
require "monitor"
require "io/wait"

# Ledger: event sourcing on the server, in classes. This file loads the core, which has no
# dependency on Rails. `ledger-rails` loads the Rails parts.
module Ledger
end

require_relative "ledger/version"
require_relative "ledger/errors"
require_relative "ledger/ids"
require_relative "ledger/casing"
require_relative "ledger/utc"
require_relative "ledger/stream_name"
require_relative "ledger/message_data"
require_relative "ledger/attributes"
require_relative "ledger/registry"
require_relative "ledger/message"
require_relative "ledger/entity"
require_relative "ledger/projection"
require_relative "ledger/handler"
require_relative "ledger/presenter"
require_relative "ledger/cache"
require_relative "ledger/store"
require_relative "ledger/publisher"
require_relative "ledger/result"
require_relative "ledger/runtime"
require_relative "ledger/consumer"
require_relative "ledger/view"
require_relative "ledger/process"
require_relative "ledger/clock"
require_relative "ledger/host"
require_relative "ledger/contract"
require_relative "ledger/cloud_events"
require_relative "ledger/inspector"
require_relative "ledger/tools"
require_relative "ledger/stores/memory"
