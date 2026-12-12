// Small helpers of the templates.
export const eq = (a: unknown, b: unknown): boolean => a === b
export const not = (value: unknown): boolean => !value

/** `2026-12-12T10:00:00.000Z` as `2026-12-12 10:00`. */
export const shortTime = (value: unknown): string =>
  typeof value === 'string' && value.length >= 16 ? `${value.slice(0, 10)} ${value.slice(11, 16)}` : value == null ? '' : String(value)

export const signed = (value: unknown): string => (typeof value === 'number' && value > 0 ? `+${value}` : String(value ?? ''))

const DAY_MS = 86_400_000
export const daysAfter = (now: string, days: number): string => new Date(new Date(now).getTime() + days * DAY_MS).toISOString()
export const minutesAfter = (now: string, minutes: number): string => new Date(new Date(now).getTime() + minutes * 60_000).toISOString()

/** A short random ID for an order, a redemption or a hold. */
export const shortId = (prefix: string): string => `${prefix}-${crypto.randomUUID().slice(0, 8)}`

/** The values of a form, as strings. */
export function formValues(event: Event): Record<string, string> {
  event.preventDefault()
  const form = event.target as HTMLFormElement
  const values: Record<string, string> = {}
  for (const [key, value] of new FormData(form)) values[key] = String(value)
  return values
}
