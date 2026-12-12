import type { EventType } from './message.js'
import type { Runtime } from './runtime.js'

export const CONTRACT_FORMAT = 1

/** Builds ledger-contract.json (conformance/contract.schema.json) from a runtime. */
export function contract(runtime: Runtime, server = '@ledger-ts/server 0.1.0'): Record<string, unknown> {
  const eventTypes = new Set<EventType<any>>()
  for (const handler of runtime.handlers) for (const eventType of handler.projection.eventTypes) eventTypes.add(eventType)
  for (const commandType of runtime.commandTypes) for (const rejection of commandType.rejections) eventTypes.add(rejection.event)

  return {
    format: CONTRACT_FORMAT,
    server,
    commands: runtime.commandTypes.map((commandType) => ({
      type: commandType.type,
      ...(commandType.title ? { title: commandType.title } : {}),
      category: commandType.category,
      idField: commandType.idField,
      mode: commandType.mode,
      ...(commandType.entityFrom ? { entityFrom: commandType.entityFrom } : {}),
      fields: commandType.shape.contractFields(),
      schema: commandType.jsonSchema(),
      ...(commandType.reservation
        ? { reservation: { category: commandType.reservation.category, field: commandType.reservation.field } }
        : {}),
      rejections: commandType.rejections.map((rejection) => ({ event: rejection.event.type, reasons: rejection.reasons })),
    })),
    events: [...eventTypes].map((eventType) => ({
      type: eventType.type,
      schemaVersion: eventType.schemaVersion,
      fields: eventType.shape.contractFields(),
      schema: eventType.jsonSchema(),
    })),
    presenters: [...runtime.presenters.values()].map((presenter) => ({
      name: presenter.name,
      category: presenter.category,
      fields: presenter.contractFields(),
    })),
    topics: { command: 'ledger.command.{id}', entity: 'ledger.entity.{streamName}' },
  }
}
