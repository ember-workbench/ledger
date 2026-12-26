const NO_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/

/** Reads a time. A time with no offset is in UTC, whatever the zone of the server. */
export const parseTime = (text: string): Date => new Date(NO_OFFSET.test(text) ? `${text}Z` : text)
