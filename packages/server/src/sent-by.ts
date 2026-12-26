import type { MessageData } from './message-data.js'

/** True when the command has a user, and `id` is the ID of that user. */
export const sentBy = (command: MessageData | null, id: string | null): boolean =>
  Boolean(id) && String(command?.metadata['userId'] ?? '') === id
