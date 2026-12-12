/** Publishes results and entity changes on topics. */
export interface Publisher {
  publish(topic: string, payload: Record<string, unknown>): void | Promise<void>
}

export const commandTopic = (id: string): string => `ledger.command.${id}`
export const entityTopic = (streamName: string): string => `ledger.entity.${streamName}`

/** Publishes nothing. */
export const nullPublisher: Publisher = { publish: () => undefined }

/** Keeps each publication in a list. For tests. */
export class MemoryPublisher implements Publisher {
  readonly publications: [string, Record<string, unknown>][] = []

  publish(topic: string, payload: Record<string, unknown>): void {
    this.publications.push([topic, payload])
  }

  on(topic: string): Record<string, unknown>[] {
    return this.publications.filter(([name]) => name === topic).map(([, payload]) => payload)
  }
}

/** A Dovetail server: `publish(room, document)`. */
/** The JSON:API document of a Ledger topic. */
export type TopicDocument = {
  data: { type: 'ledger-command-results' | 'ledger-entity-changes'; id: string; attributes: Record<string, any> }
}

/** The part of a Dovetail server (`@dovetail-ts/server`) that the publisher uses. */
export interface DovetailLike {
  publish(room: string, document: TopicDocument): unknown
}

/**
 * Publishes the Ledger topics as Dovetail rooms. Each message is a JSON:API document:
 * `ledger-command-results` for a command topic, `ledger-entity-changes` for an entity topic.
 */
export function dovetailPublisher(server: DovetailLike | (() => DovetailLike)): Publisher {
  return {
    publish(topic, payload) {
      const target = typeof server === 'function' ? server() : server
      const command = commandTopic('')
      const [type, id]: [TopicDocument['data']['type'], string] = topic.startsWith(command)
        ? ['ledger-command-results', topic.slice(command.length)]
        : ['ledger-entity-changes', topic.slice(entityTopic('').length)]
      target.publish(topic, { data: { type, id, attributes: payload } })
    },
  }
}
