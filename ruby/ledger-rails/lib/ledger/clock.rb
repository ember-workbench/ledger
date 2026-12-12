# frozen_string_literal: true

module Ledger
  # A process on a clock. The host calls `tick` one time in each interval.
  #
  #   class ExpiryClock < Ledger::Clock
  #     clock_name :expiry
  #     every 300
  #
  #     def tick(now)
  #       ExpiringLot.where("expires_at <= ?", now).distinct.pluck(:account_id).each do |id|
  #         send_command Expire.new(account_id: id)
  #       end
  #     end
  #   end
  #
  # The intervals start at the Unix epoch. `now` is the start of the interval, and each command
  # gets a deterministic ID from the clock name, the interval and a key. The default key is the
  # command type and the entity ID. So a late run or a second run in the same interval sends the
  # same IDs, and the runtime replays them.
  class Clock
    class << self
      def clock_name(value = nil)
        @clock_name = value.to_s if value
        @clock_name || raise(ConfigurationError, "#{name} has no clock_name")
      end

      # The interval in seconds.
      def every(seconds = nil)
        @every = Integer(seconds) if seconds
        @every || raise(ConfigurationError, "#{name} has no interval. Declare it with `every <seconds>`.")
      end

      # The start of the interval that has the time.
      def slot(time) = Time.at((time.to_i / every) * every).utc
    end

    attr_reader :runtime, :now, :results

    def initialize(runtime, now)
      @runtime = runtime
      @now = now
      @results = []
    end

    def tick(_now)
      raise ConfigurationError, "#{self.class.name} has no tick method"
    end

    # Sends a command with a deterministic ID. Gives its result.
    def send_command(command, key: "#{command.type}/#{command.entity_id}", mode: nil)
      id = Ids.uuid5("clock/#{self.class.clock_name}/#{now.to_i}/#{key}")
      result = runtime.send_command(command, id: id, mode: mode, metadata: { "commandTime" => Message.format_time(now) })
      results << result
      result
    end
  end
end
