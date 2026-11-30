/**
 * A reason code: why something happened, as a short fixed word the
 * interface can map to a sentence and a report can count. It is upper
 * snake case, such as SCREENING_HOLD or PROVIDER_REJECTED, and at most
 * 64 characters.
 *
 * A reason is never a sentence. It is stored in tables that cannot be
 * edited, so free text, and whatever personal data comes with it, must
 * not get in. The details of one case go in the `detail` next to it.
 */
export const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/

/** The same pattern for a CHECK in Postgres. */
export const REASON_CODE_SQL_PATTERN = '^[A-Z][A-Z0-9_]{0,63}$'

export function isReasonCode(value: unknown): value is string {
  return typeof value === 'string' && REASON_CODE_PATTERN.test(value)
}
