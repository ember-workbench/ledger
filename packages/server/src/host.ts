import { Consumer } from './consumer.js'
import type { Runtime } from './runtime.js'

/**
 * Runs a consumer on the command streams of each handler category. In async mode, it handles the
 * commands. In direct mode, it finishes the commands that a request did not finish.
 */
export class Host {
  readonly consumers: Consumer[]
  #stopped = false

  constructor(
    readonly runtime: Runtime,
    options: { name?: string; groupMember?: number; groupSize?: number } = {},
  ) {
    const categories = [...new Set(runtime.handlers.map((handler) => handler.category))]
    this.consumers = categories.map(
      (category) =>
        new Consumer({
          messageStore: runtime.messageStore,
          category: `${category}:command`,
          name: options.name ?? 'host',
          groupMember: options.groupMember ?? null,
          groupSize: options.groupSize ?? null,
        }),
    )
  }

  /** Reads each category one time. Gives the counts of the outcomes. */
  async runOnce(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {}
    for (const consumer of this.consumers) {
      const result = await consumer.runOnce((message) => this.runtime.consumeCommand(message))
      for (const [key, value] of Object.entries(result)) counts[key] = (counts[key] ?? 0) + value
    }
    return counts
  }

  /** Reads until `stop()`. Waits `intervalMs` after a read that gave no messages. */
  async run(intervalMs = 100): Promise<void> {
    while (!this.#stopped) {
      const counts = await this.runOnce()
      if (Object.values(counts).reduce((sum, value) => sum + value, 0) === 0) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs))
      }
    }
  }

  stop(): void {
    this.#stopped = true
  }
}
