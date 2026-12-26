import type { Permission } from '../authz/permissions'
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
  type GateAnswer,
} from '../ops/gate'
import type { CustomerStatus } from './customer'
import { CUSTOMER_STATUS_ERROR_CODES } from './status-change'

/**
 * Whether a member of staff may freeze an account, or ask to let it go
 * on, and if not, why. The server asks it before it acts, and the page of
 * the customer shows the button with its answer (src/domain/ops/gate.ts).
 */
export const CUSTOMER_FREEZE_PERMISSION =
  'ops:customers:freeze' satisfies Permission
export const CUSTOMER_UNFREEZE_PERMISSION =
  'ops:customers:unfreeze' satisfies Permission

export const CUSTOMER_OPS_ACTIONS = ['freeze', 'unfreeze'] as const
export type CustomerOpsAction = (typeof CUSTOMER_OPS_ACTIONS)[number]

/** The codes the API answers with when a customer's record refuses. */
export const CUSTOMER_OPS_ERROR_CODES = {
  /** Somebody froze it already. */
  frozen: 'CUSTOMER_FROZEN',
  /** There is no freeze to lift. */
  not_frozen: 'CUSTOMER_NOT_FROZEN',
  /** It is the caller's own account. */
  own_record: 'CUSTOMER_OWN_RECORD',
} as const

/** In the order they are checked. */
export const CUSTOMER_GATE_REASONS = [
  CUSTOMER_STATUS_ERROR_CODES.closed,
  CUSTOMER_OPS_ERROR_CODES.frozen,
  CUSTOMER_OPS_ERROR_CODES.not_frozen,
  'CUSTOMER_FREEZE_NOT_PERMITTED',
  'CUSTOMER_UNFREEZE_NOT_PERMITTED',
  CUSTOMER_OPS_ERROR_CODES.own_record,
  /** In demo mode: one of the people every visitor shares. */
  DEMO_LIMIT_CODES.person_fixed,
  /** In demo mode: a customer another visitor started. */
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type CustomerGateReason = (typeof CUSTOMER_GATE_REASONS)[number]

/** The sentence for each reason of the product's own. */
export const CUSTOMER_GATE_MESSAGES = {
  CUSTOMER_CLOSED: 'This account is closed, and it stays closed.',
  CUSTOMER_FROZEN: 'This account is frozen already.',
  CUSTOMER_NOT_FROZEN: 'This account is not frozen.',
  CUSTOMER_FREEZE_NOT_PERMITTED:
    'Your role can look at customers but cannot freeze an account.',
  CUSTOMER_UNFREEZE_NOT_PERMITTED:
    'Only an admin can ask to let a frozen account go on.',
  CUSTOMER_OWN_RECORD:
    'This is your own account. Someone else in ops has to decide about it.',
} as const satisfies Partial<Record<CustomerGateReason, string>>

export type CustomerActionAnswer = GateAnswer<CustomerGateReason>
export type CustomerActionGate = Gate<CustomerOpsAction, CustomerGateReason>

export interface CustomerGateInput {
  customer: { status: CustomerStatus }
  /** What the person's roles allow. */
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  /** The user id of the customer. */
  customerUserId: string
  /**
   * In demo mode only: why nobody may touch this account, for a person
   * whom every visitor shares.
   */
  sharedPerson?: string
  /** In demo mode only: the journey of the customer, and the caller's. */
  journey?: JourneyCheck
}

const RULES = {
  freeze: {
    from: 'active',
    wrongState: CUSTOMER_OPS_ERROR_CODES.frozen,
    permission: CUSTOMER_FREEZE_PERMISSION,
    notPermitted: 'CUSTOMER_FREEZE_NOT_PERMITTED',
    staff: 'Riley',
  },
  unfreeze: {
    from: 'restricted',
    wrongState: CUSTOMER_OPS_ERROR_CODES.not_frozen,
    permission: CUSTOMER_UNFREEZE_PERMISSION,
    notPermitted: 'CUSTOMER_UNFREEZE_NOT_PERMITTED',
    staff: 'Morgan',
  },
} as const

/**
 * For each action, whether this person may take it now. The rules, in
 * order:
 *
 * 1. The account is not closed, and it is not already what the action
 *    would make it.
 * 2. The person holds the permission. A reviewer may freeze. Only an
 *    admin asks to let an account go on, and somebody else approves.
 * 3. It is not their own account.
 * 4. In demo mode, it is nobody whom every visitor shares, and no
 *    customer whom another visitor started.
 */
export function customerActionGate(
  input: CustomerGateInput
): CustomerActionGate {
  const { status } = input.customer
  return gateOf(CUSTOMER_OPS_ACTIONS, (action) => {
    const rule = RULES[action]
    return firstRefusal<CustomerGateReason>([
      needsState<CustomerStatus, CustomerGateReason>(
        { state: status, accepted: ['active', 'restricted'] },
        'CUSTOMER_CLOSED',
        CUSTOMER_GATE_MESSAGES.CUSTOMER_CLOSED
      ),
      needsState<CustomerStatus, CustomerGateReason>(
        { state: status, accepted: [rule.from] },
        rule.wrongState,
        CUSTOMER_GATE_MESSAGES[rule.wrongState]
      ),
      needsPermission(
        { permissions: input.permissions, permission: rule.permission },
        rule.notPermitted,
        CUSTOMER_GATE_MESSAGES[rule.notPermitted]
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.customerUserId },
        'CUSTOMER_OWN_RECORD',
        CUSTOMER_GATE_MESSAGES.CUSTOMER_OWN_RECORD
      ),
      {
        passes: input.sharedPerson === undefined,
        reason: 'DEMO_PERSON_FIXED',
        message: input.sharedPerson ?? '',
      },
      needsSameTour(input.journey, rule.staff),
    ])
  })
}
