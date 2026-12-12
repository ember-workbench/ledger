import { ConfigurationError } from './errors.js'
import { uuid5 } from './ids.js'
import { formatTime, type Message } from './message.js'
import type { Result } from './result.js'
import type { Runtime } from './runtime.js'

export interface ClockSendOptions {
  /** The key of the deterministic ID. The default is the command type and the entity ID. */
  key?: string
  mode?: 'direct' | 'async'
}

/** What a tick function gets. */
export class ClockContext {
  readonly results: Result[] = []

  constructor(
    readonly runtime: Runtime,
    readonly clock: Clock,
    /** The start of the interval. */
    readonly now: Date,
  ) {}

  /** Sends a command with a deterministic ID. Gives its result. */
  async sendCommand(command: Message<any>, options: ClockSendOptions = {}): Promise<Result> {
    const commandType = this.runtime.commandType(command.type)
    const key = options.key ?? `${command.type}/${commandType.entityId(command)}`
    const id = uuid5(`clock/${this.clock.name}/${Math.floor(this.now.getTime() / 1000)}/${key}`)
    const result = await this.runtime.sendCommand(command, {
      id,
      metadata: { commandTime: formatTime(this.now) },
      ...(options.mode ? { mode: options.mode } : {}),
    })
    this.results.push(result)
    return result
  }
}

export interface ClockOptions {
  name: string
  /** The interval in seconds. */
  every: number
  tick: (now: Date, context: ClockContext) => unknown
}

/**
 * A process on a clock. The host calls `tick` one time in each interval.
 *
 *   const expiry = defineClock({ name: 'expiry', every: 300, tick: async (now, c) => {
 *     for (const id of await expiringAccounts(now)) await c.sendCommand(Expire.create({ accountId: id }))
 *   } })
 *
 * The intervals start at the Unix epoch. `now` is the start of the interval, and each command
 * gets a deterministic ID from the clock name, the interval and a key. So a late run or a second
 * run in the same interval sends the same IDs, and the runtime replays them.
 */
export class Clock {
  readonly name: string
  readonly every: number
  readonly tick: ClockOptions['tick']

  constructor(options: ClockOptions) {
    if (!options.name) throw new ConfigurationError('A clock needs a name')
    if (!(options.every > 0)) throw new ConfigurationError(`The clock ${options.name} needs an interval in seconds`)
    this.name = options.name
    this.every = options.every
    this.tick = options.tick
  }

  /** The start of the interval that has the time. */
  slot(time: Date): Date {
    const seconds = Math.floor(time.getTime() / 1000)
    return new Date((seconds - (seconds % this.every)) * 1000)
  }
}

export const defineClock = (options: ClockOptions): Clock => new Clock(options)
