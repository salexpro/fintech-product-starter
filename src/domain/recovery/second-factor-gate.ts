import type { Permission } from '../authz/permissions'
import type { CustomerStatus } from '../customers/customer'
import { CUSTOMER_GATE_MESSAGES } from '../customers/ops-gate'
import { DEMO_JOURNEY_CODES, type JourneyCheck } from '../demo/journeys'
import { DEMO_LIMIT_CODES } from '../demo/limits'
import {
  firstRefusal,
  gateOf,
  needsAnotherPerson,
  needsPermission,
  needsSameTour,
  needsState,
  type Gate,
} from '../ops/gate'

/**
 * Whether a member of staff may ask to take a customer's second factor away,
 * and if not, why. The server asks it before it acts, and the page of the
 * customer shows the button with its answer (src/domain/ops/gate.ts).
 */
export const SECOND_FACTOR_REMOVE_PERMISSION =
  'ops:second-factor:remove' satisfies Permission

export const SECOND_FACTOR_ACTIONS = ['remove'] as const
export type SecondFactorAction = (typeof SECOND_FACTOR_ACTIONS)[number]

/** In the order they are checked. */
export const SECOND_FACTOR_GATE_REASONS = [
  'CUSTOMER_CLOSED',
  /** There is nothing to take away. */
  'NO_SECOND_FACTOR',
  'SECOND_FACTOR_REMOVE_NOT_PERMITTED',
  'CUSTOMER_OWN_RECORD',
  DEMO_LIMIT_CODES.person_fixed,
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type SecondFactorGateReason = (typeof SECOND_FACTOR_GATE_REASONS)[number]

export const SECOND_FACTOR_GATE_MESSAGES = {
  NO_SECOND_FACTOR:
    'This customer has no second factor. They sign in with their password and set one up.',
  SECOND_FACTOR_REMOVE_NOT_PERMITTED:
    'Only an admin can ask to take a second factor away.',
} as const

export type SecondFactorGate = Gate<SecondFactorAction, SecondFactorGateReason>

export interface SecondFactorGateInput {
  customer: { status: CustomerStatus }
  hasSecondFactor: boolean
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  customerUserId: string
  /** In demo mode only: why nobody may touch this account. */
  sharedPerson?: string
  /** In demo mode only: the journey of the customer, and the caller's. */
  journey?: JourneyCheck
}

/**
 * A frozen account is no obstacle: whoever took it over may have set up an
 * app of their own, and that has to go before the account goes on.
 */
export function secondFactorGate(
  input: SecondFactorGateInput
): SecondFactorGate {
  return gateOf(SECOND_FACTOR_ACTIONS, () =>
    firstRefusal<SecondFactorGateReason>([
      needsState<CustomerStatus, SecondFactorGateReason>(
        { state: input.customer.status, accepted: ['active', 'restricted'] },
        'CUSTOMER_CLOSED',
        CUSTOMER_GATE_MESSAGES.CUSTOMER_CLOSED
      ),
      {
        passes: input.hasSecondFactor,
        reason: 'NO_SECOND_FACTOR',
        message: SECOND_FACTOR_GATE_MESSAGES.NO_SECOND_FACTOR,
      },
      needsPermission(
        {
          permissions: input.permissions,
          permission: SECOND_FACTOR_REMOVE_PERMISSION,
        },
        'SECOND_FACTOR_REMOVE_NOT_PERMITTED',
        SECOND_FACTOR_GATE_MESSAGES.SECOND_FACTOR_REMOVE_NOT_PERMITTED
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.customerUserId },
        'CUSTOMER_OWN_RECORD',
        CUSTOMER_GATE_MESSAGES.CUSTOMER_OWN_RECORD
      ),
      {
        passes: input.sharedPerson === undefined,
        reason: DEMO_LIMIT_CODES.person_fixed,
        message: input.sharedPerson ?? '',
      },
      needsSameTour(input.journey, 'Morgan'),
    ])
  )
}
