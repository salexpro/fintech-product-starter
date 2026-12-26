/**
 * Taking a customer's second factor away: for somebody who has neither the
 * phone nor a backup code. Staff have to know that it is them, and nobody
 * decides that alone (docs/runbooks/lost-second-factor.md).
 *
 * How they know is a code from a list. It goes in the audit log and to the
 * second person, and says what was done, not what anybody thinks.
 */
export const IDENTITY_RECHECKS = [
  'DOCUMENT_ON_VIDEO',
  'IDENTITY_PROVIDER',
  'IN_PERSON',
] as const
export type IdentityRecheck = (typeof IDENTITY_RECHECKS)[number]

export const IDENTITY_RECHECK_LABELS: Record<IdentityRecheck, string> = {
  DOCUMENT_ON_VIDEO: 'We saw them and their document on a video call',
  IDENTITY_PROVIDER: 'The identity provider checked them again',
  IN_PERSON: 'They came in person, with their document',
}
