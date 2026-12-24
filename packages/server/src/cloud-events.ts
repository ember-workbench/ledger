import { schemaVersionOf, type MessageData } from './message-data.js'

const text = (value: number | null | undefined): string | null => (value === null || value === undefined ? null : String(value))

/** The CloudEvents 1.0 form of a message, for other systems (conformance/README.md). */
export function toCloudEvent(message: MessageData, options: { source: string }): Record<string, unknown> {
  const metadata = message.metadata ?? {}
  const event: Record<string, unknown> = {
    specversion: '1.0',
    id: message.id,
    source: options.source,
    type: message.type,
    subject: message.streamName,
    time: message.time ? message.time.toISOString() : null,
    datacontenttype: 'application/json',
    data: message.data,
    ledgerposition: text(message.position),
    ledgerglobalposition: message.globalPosition ? String(message.globalPosition) : null,
    ledgercausationid: metadata['causationMessageId'] ?? null,
    ledgercorrelation: metadata['correlationStreamName'] ?? null,
  }
  const schemaVersion = schemaVersionOf(message)
  if (schemaVersion !== 1) event['ledgerschemaversion'] = String(schemaVersion)
  return Object.fromEntries(Object.entries(event).filter(([, value]) => value !== null && value !== undefined))
}
