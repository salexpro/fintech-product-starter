import type { Permission } from '../authz/permissions'
import {
  DEMO_JOURNEY_CODES,
  otherTourMessage,
  type JourneyCheck,
} from '../demo/journeys'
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
import type { BusinessApplicationState } from './application'
import { BUSINESS_ERROR_CODES } from './errors'
import type { CheckOutcome } from './sandbox'

/**
 * What a member of staff may do with a business application, and for
 * each thing they may not, why. The server asks before it decides, and
 * the screen shows the same answer (src/domain/ops/gate.ts).
 */
export const KYB_OPS_ACTIONS = ['approve', 'request_changes', 'reject'] as const
export type KybOpsAction = (typeof KYB_OPS_ACTIONS)[number]

/** The permission that lets a person decide an application. */
export const KYB_DECIDE_PERMISSION = 'ops:kyb:decide' satisfies Permission

/** Why an action is not open, in the order the rules are checked. */
export const KYB_GATE_REASONS = [
  /** The application does not wait for a reviewer. */
  BUSINESS_ERROR_CODES.not_in_review,
  /** The person's role does not let them decide applications. */
  'KYB_DECIDE_NOT_PERMITTED',
  /** The application is the person's own. */
  BUSINESS_ERROR_CODES.own_application,
  /** For an approval: a check of the company or of a person failed. */
  BUSINESS_ERROR_CODES.check_failed,
  /** In demo mode: it was made in another visitor's tour. */
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type KybGateReason = (typeof KYB_GATE_REASONS)[number]
export type KybActionAnswer = GateAnswer<KybGateReason>
export type KybActionGate = Gate<KybOpsAction, KybGateReason>

export interface KybGateInput {
  application: { state: BusinessApplicationState }
  /** What the checks found, of the company and of everyone listed now. */
  outcomes: readonly (CheckOutcome | null)[]
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  /** The user id of the customer who applied. */
  applicantUserId: string
  /** In demo mode only: the application's journey and the caller's. */
  journey?: JourneyCheck
}

/** The sentence for a reason, for an application in the given state. */
export function kybGateMessage(
  reason: KybGateReason,
  state: BusinessApplicationState
): string {
  switch (reason) {
    case 'KYB_APPLICATION_NOT_IN_REVIEW':
      switch (state) {
        case 'approved':
          return 'This application was approved already. It is decided once.'
        case 'rejected':
          return 'This application was rejected already. It is decided once.'
        case 'expired':
          return 'This application was closed without a decision. There is nothing to decide.'
        default:
          return 'This application is not waiting for a reviewer.'
      }
    case 'KYB_DECIDE_NOT_PERMITTED':
      return 'Your role can look at business reviews but cannot decide them.'
    case 'KYB_OWN_APPLICATION':
      return 'This application is your own. Someone else in ops has to decide it.'
    case 'DEMO_OTHER_TOUR':
      return otherTourMessage('Riley')
    case 'KYB_CHECK_FAILED':
      return 'A check failed, so this cannot be approved. Ask for a change or reject it.'
  }
}

/** For each action on an application, whether this person may take it now. */
export function kybActionGate(input: KybGateInput): KybActionGate {
  const { application, permissions, actorId, applicantUserId } = input
  const message = (reason: KybGateReason) =>
    kybGateMessage(reason, application.state)

  return gateOf(KYB_OPS_ACTIONS, (action) =>
    firstRefusal<KybGateReason>([
      needsState(
        { state: application.state, accepted: ['in_review'] },
        'KYB_APPLICATION_NOT_IN_REVIEW',
        message('KYB_APPLICATION_NOT_IN_REVIEW')
      ),
      needsPermission(
        { permissions, permission: KYB_DECIDE_PERMISSION },
        'KYB_DECIDE_NOT_PERMITTED',
        message('KYB_DECIDE_NOT_PERMITTED')
      ),
      needsAnotherPerson(
        { actorId, ownerUserId: applicantUserId },
        'KYB_OWN_APPLICATION',
        message('KYB_OWN_APPLICATION')
      ),
      {
        // An outcome that is missing counts as failed: nothing was
        // checked, so nothing can be approved
        passes:
          action !== 'approve' ||
          input.outcomes.every(
            (outcome) => outcome === 'clear' || outcome === 'refer'
          ),
        reason: 'KYB_CHECK_FAILED',
        message: message('KYB_CHECK_FAILED'),
      },
      needsSameTour(input.journey, 'Riley'),
    ])
  )
}

/** Whether an approval has to say why: something was referred or flagged. */
export function approvalNeedsReason(input: {
  outcomes: readonly (CheckOutcome | null)[]
  flags: readonly string[]
}): boolean {
  return input.flags.length > 0 || input.outcomes.includes('refer')
}
