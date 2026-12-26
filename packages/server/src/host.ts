import { ConfigurationError } from './errors.js'
import { Consumer } from './consumer.js'
import type { MessageData } from './message-data.js'
import type { Runtime } from './runtime.js'

type Handle = (message: MessageData) => Promise<string>

/** A category that a host reads, and what it does with each message. */
interface Source {
  category: string
  name: string
  correlation: string | null
  handle: Handle
}

const commandSources = (runtime: Runtime, name: string): Source[] =>
  [...new Set(runtime.handlers.map((handler) => handler.category))].map((category) => ({
    category: `${category}:command`,
    name,
    correlation: null,
    handle: (message) => runtime.consumeCommand(message),
  }))

const viewSources = (runtime: Runtime): Source[] =>
  runtime.views
    .filter((view) => !view.inline)
    .flatMap((view) =>
      [...view.reads].map((category) => ({
        category,
        name: view.name,
        correlation: null,
        handle: (message) => runtime.applyView(view, message),
      })),
    )

const processSources = (runtime: Runtime): Source[] =>
  [...runtime.processes].flatMap((process) =>
    [...process.reads].map((source) => ({
      category: source.category,
      name: process.name,
      correlation: source.correlation ?? null,
      handle: (message) => runtime.runProcess(process, message),
    })),
  )

/**
 * Runs the consumers and the clocks of a runtime:
 *
 * - a consumer on the command streams of each handler category, named `name`. In async mode it
 *   handles the commands. In direct mode it finishes the commands that a request did not finish.
 * - a consumer for each async view and each category that it reads, named after the view.
 * - a consumer for each process and each category that it reads, named after the process.
 * - each clock, one time in each of its intervals.
 */
export class Host {
  readonly consumers: [Consumer, Handle][] = []
  readonly #lastSlots = new Map<string, number>()
  #stopped = false
  readonly #waits = new Set<() => void>()

  constructor(
    readonly runtime: Runtime,
    options: { name?: string; groupMember?: number; groupSize?: number } = {},
  ) {
    const group = { groupMember: options.groupMember ?? null, groupSize: options.groupSize ?? null }
    for (const { handle, ...source } of [
      ...commandSources(runtime, options.name ?? 'host'),
      ...viewSources(runtime),
      ...processSources(runtime),
    ]) {
      this.consumers.push([new Consumer({ messageStore: runtime.messageStore, ...source, ...group }), handle])
    }
  }

  /** Reads each consumer one time. Gives the counts of the outcomes. */
  async consume(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {}
    for (const [consumer, handle] of this.consumers) {
      const result = await consumer.runOnce(handle)
      for (const [key, value] of Object.entries(result)) counts[key] = (counts[key] ?? 0) + value
    }
    return counts
  }

  /** Runs each clock that has a new interval at the time `now`. Gives the count of the commands sent. */
  async tick(now: Date = this.runtime.clock()): Promise<number> {
    let sent = 0
    for (const clock of this.runtime.clocks) {
      const slot = clock.slot(now).getTime()
      if (this.#lastSlots.get(clock.name) === slot) continue
      this.#lastSlots.set(clock.name, slot)
      sent += (await this.runtime.tick(clock, now)).sent
    }
    return sent
  }

  /** Reads each consumer one time, then runs the clocks. Gives the counts of the outcomes. */
  async runOnce(): Promise<Record<string, number>> {
    const counts = await this.consume()
    const sent = await this.tick()
    if (sent > 0) counts['sent'] = (counts['sent'] ?? 0) + sent
    return counts
  }

  /** Runs until `stop()`. Waits `intervalMs` after a run that gave no messages. */
  async run(intervalMs = 100): Promise<void> {
    while (!this.#stopped) {
      const counts = await this.runOnce()
      if (Object.values(counts).reduce((sum, value) => sum + value, 0) === 0) {
        await this.#wait(intervalMs)
      }
    }
  }

  /** Waits, or returns at once when the host stops. */
  #wait(ms: number): Promise<void> {
    if (this.#stopped) return Promise.resolve()
    return new Promise((resolve) => {
      const end = () => {
        clearTimeout(timer)
        this.#waits.delete(end)
        resolve()
      }
      const timer = setTimeout(end, ms)
      this.#waits.add(end)
    })
  }

  /** Ends `run()` after its current read. A wait ends at once. */
  stop(): void {
    this.#stopped = true
    for (const end of this.#waits) end()
  }

  /**
   * Moves each consumer with the name back to the start of its category. The next run gives it each
   * message again. A host with no group moves each member of a group. A member moves only itself.
   */
  async rewind(name: string): Promise<void> {
    const selected = this.consumers.filter(([consumer]) => consumer.name === name)
    if (selected.length === 0) throw new ConfigurationError(`No consumer is named ${name}`)
    for (const [consumer] of selected) await consumer.seek(0)
  }
}
