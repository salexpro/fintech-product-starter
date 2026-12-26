/**
 * Freezing an account, and letting it go on.
 *
 * A frozen account has the status `restricted`. One person freezes it,
 * because speed matters when somebody else is in there. Two people let
 * it go on, because that lets money leave again (ADR 0026).
 *
 * The reasons are codes from a list. They go in logs that cannot be
 * edited, and the customer is never told them: it may be a case.
 */
export const FREEZE_REASONS = [
  /** The customer called: they did not do this. */
  'TAKEOVER_REPORTED',
  /** Staff see signs of it, and have not reached the customer. */
  'TAKEOVER_SUSPECTED',
  /** A lost phone, or any other reason of their own. */
  'CUSTOMER_ASKED',
  /** The customer may be the one who misuses it. */
  'MISUSE_SUSPECTED',
  /** A court or an authority ordered it. */
  'AUTHORITY_ORDERED',
] as const
export type FreezeReason = (typeof FREEZE_REASONS)[number]

export const FREEZE_REASON_LABELS: Record<FreezeReason, string> = {
  TAKEOVER_REPORTED: 'The customer says it was not them',
  TAKEOVER_SUSPECTED: 'Somebody else may be in the account',
  CUSTOMER_ASKED: 'The customer asked for it',
  MISUSE_SUSPECTED: 'The account may be misused',
  AUTHORITY_ORDERED: 'A court or an authority ordered it',
}

/** Why a frozen account may go on. */
export const UNFREEZE_REASONS = [
  'CUSTOMER_IDENTIFIED',
  'NOTHING_FOUND',
  'FROZEN_BY_MISTAKE',
  'ORDER_LIFTED',
] as const
export type UnfreezeReason = (typeof UNFREEZE_REASONS)[number]

export const UNFREEZE_REASON_LABELS: Record<UnfreezeReason, string> = {
  CUSTOMER_IDENTIFIED: 'We reached the customer and know it is them',
  NOTHING_FOUND: 'We looked and found nothing wrong',
  FROZEN_BY_MISTAKE: 'It was frozen by mistake',
  ORDER_LIFTED: 'The order was lifted',
}

export function isFreezeReason(value: unknown): value is FreezeReason {
  return (
    typeof value === 'string' &&
    (FREEZE_REASONS as readonly string[]).includes(value)
  )
}

/**
 * A reason of a change of status in words, or null for one this file does
 * not know, such as the reason of a rule.
 */
export function statusReasonLabel(reason: string | null): string | null {
  if (reason === null) return null
  const labels: Record<string, string> = {
    ...FREEZE_REASON_LABELS,
    ...UNFREEZE_REASON_LABELS,
  }
  return Object.hasOwn(labels, reason) ? labels[reason] : null
}

/**
 * Whether the account was frozen after something was asked for, or after a
 * person last decided that it may go out. Each freeze counts up on the
 * customer, and what they ask for keeps the count of its moment. It is that
 * count and nothing else that stops a payment at its hand-over, whatever else
 * stopped it on the way (src/server/customers/standing.ts).
 */
export const wasFrozenSince = (
  asked: { customerFreezes: number },
  customer: { freezes: number }
): boolean => asked.customerFreezes !== customer.freezes

/** Whether somebody else may have been in the account. */
export const isTakeover = (reason: string | null): boolean =>
  reason === 'TAKEOVER_REPORTED' || reason === 'TAKEOVER_SUSPECTED'
