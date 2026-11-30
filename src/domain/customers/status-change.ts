import { defineStateMachine } from '../shared/state-machine'
import { CUSTOMER_STATUSES, type CustomerStatus } from './customer'

/**
 * The life of a customer's status. A new customer is `active`. Staff or
 * a rule can restrict an account and lift the restriction again. A
 * closed account is the end: it never comes back.
 */
export const customerStatusMachine = defineStateMachine({
  name: 'customer',
  states: CUSTOMER_STATUSES,
  initial: 'active',
  transitions: {
    active: ['restricted', 'closed'],
    restricted: ['active', 'closed'],
  },
  terminal: ['closed'],
})

/** The codes the API answers with when a status change is refused. */
export const CUSTOMER_STATUS_ERROR_CODES = {
  /** The account is closed, and a closed account stays closed. */
  closed: 'CUSTOMER_CLOSED',
} as const

export type CustomerStatusErrorCode =
  (typeof CUSTOMER_STATUS_ERROR_CODES)[keyof typeof CUSTOMER_STATUS_ERROR_CODES]

export type StatusChangeDecision =
  /** `changed` is false when the customer already has the status. */
  | { allowed: true; changed: boolean }
  | { allowed: false; code: CustomerStatusErrorCode; reason: string }

/**
 * Whether a customer's status may go from one value to another.
 *
 * - Asking for the status the customer already has is allowed and
 *   changes nothing, so the same request can be sent again.
 * - A closed account cannot be reopened or restricted. Reopening would
 *   bring back balances and history under an account that was ended
 *   on purpose. A person who returns gets a new decision by staff, not
 *   an old row flipped back.
 */
export function decideStatusChange(change: {
  from: CustomerStatus
  to: CustomerStatus
}): StatusChangeDecision {
  const { from, to } = change
  if (from === to) return { allowed: true, changed: false }
  if (customerStatusMachine.canTransition(from, to)) {
    return { allowed: true, changed: true }
  }
  return {
    allowed: false,
    code: CUSTOMER_STATUS_ERROR_CODES.closed,
    reason: 'This account is closed, and a closed account cannot be reopened.',
  }
}
