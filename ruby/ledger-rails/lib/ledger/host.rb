# frozen_string_literal: true

module Ledger
  # Runs the consumers and the clocks of a runtime:
  #
  # - a consumer on the command streams of each handler category, named `name`. In async mode it
  #   handles the commands. In direct mode it finishes the commands that a request did not finish.
  # - a consumer for each async view and each category that it reads, named after the view.
  # - a consumer for each process and each category that it reads, named after the process.
  # - each clock, one time in each of its intervals.
  #
  #   host = Ledger::Host.new(runtime)
  #   trap("TERM") { host.stop }
  #   host.run
  class Host
    attr_reader :runtime, :consumers

    def initialize(runtime, name: "host", group_member: nil, group_size: nil)
      @runtime = runtime
      group = { group_member: group_member, group_size: group_size }
      @consumers = command_consumers(name, group) + view_consumers(group) + process_consumers(group)
      @last_slots = {}
      @stop = false
    end

    # Reads each consumer one time. Gives the counts of the outcomes.
    def consume
      consumers.each_with_object(Hash.new(0)) do |(consumer, handle), counts|
        consumer.run_once { |message| handle.call(message) }.each { |key, value| counts[key] += value }
      end
    end

    # Runs each clock that has a new interval at the time `now`. Gives the count of the commands
    # sent.
    def tick(now = runtime.clock.call)
      runtime.clocks.sum do |clock_class|
        slot = clock_class.slot(now)
        next 0 if @last_slots[clock_class] == slot

        @last_slots[clock_class] = slot
        runtime.tick(clock_class, now)[:sent]
      end
    end

    # Reads each consumer one time, then runs the clocks. Gives the counts of the outcomes.
    def run_once
      counts = consume
      sent = tick
      counts[:sent] += sent if sent.positive?
      counts
    end

    # Reads until `stop`. Waits `interval` seconds after a run that gave no messages.
    def run(interval: 0.1)
      # A signal does not end `sleep`, and a signal handler cannot use a Mutex. It can write to a pipe.
      reader, @wake = IO.pipe
      until @stop
        counts = run_once
        reader.wait_readable(interval) if counts.values.sum.zero?
      end
    ensure
      wake = @wake
      @wake = nil
      [reader, wake].compact.each(&:close)
    end

    # Ends `run` after its current read. A wait ends at once. A signal handler can call it.
    def stop
      @stop = true
      @wake&.write_nonblock(".")
    rescue IOError
      nil # `run` ended, and closed the pipe.
    end

    # Moves each consumer with the name back to the start of its category. The next run gives it
    # each message again. A host with no group moves each member of a group. A member moves only
    # itself.
    def rewind(name)
      selected = consumers.map(&:first).select { |consumer| consumer.name == name.to_s }
      raise ConfigurationError, "No consumer is named #{name}" if selected.empty?

      selected.each { |consumer| consumer.seek(0) }
    end

    private

    def consumer(category, name, group, correlation: nil)
      Consumer.new(message_store: runtime.message_store, category: category, name: name, correlation: correlation,
                   **group)
    end

    def command_consumers(name, group)
      runtime.handlers.map(&:category).uniq.map do |category|
        [consumer("#{category}:command", name, group), ->(message) { runtime.consume_command(message) }]
      end
    end

    def view_consumers(group)
      runtime.views.reject(&:inline?).flat_map do |view_class|
        view_class.reads.map do |category|
          [consumer(category, view_class.view_name, group), ->(message) { runtime.apply_view(view_class, message) }]
        end
      end
    end

    def process_consumers(group)
      runtime.processes.flat_map do |process_class|
        process_class.sources.map do |source|
          [consumer(source.category, process_class.process_name, group, correlation: source.correlation),
           ->(message) { runtime.run_process(process_class, message) }]
        end
      end
    end
  end
end
