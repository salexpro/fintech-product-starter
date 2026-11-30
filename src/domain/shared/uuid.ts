/**
 * A UUID as Postgres writes one: 32 hex digits in groups of 8, 4, 4, 4
 * and 12, in either case.
 *
 * Check an id with it before it reaches a uuid column. Postgres answers
 * anything else with an error, and an error inside a transaction aborts
 * it, so a typo in a link would become a 500 instead of a not found.
 */
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}
