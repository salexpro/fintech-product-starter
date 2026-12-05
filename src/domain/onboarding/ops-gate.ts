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
import type { ApplicationState } from './application'
import { ONBOARDING_ERROR_CODES } from './errors'

/**
 * What a member of staff may do with an identity application, and for
 * each thing they may not, why. One pure function answers it, and two
 * places ask:
 *
 * - The server, before it decides an application. A refusal there is
 *   final.
 * - The ops screen, to show Approve and Reject disabled with the reason
 *   under them, instead of a button that fails after a click.
 *
 * The answer has the shape every action of the console shares
 * (src/domain/ops/gate.ts).
 */

/** What staff can do with an application that waits for a reviewer. */
export const KYC_OPS_ACTIONS = ['approve', 'reject'] as const
export type KycOpsAction = (typeof KYC_OPS_ACTIONS)[number]

/** The permission that lets a person approve or reject an application. */
export const KYC_DECIDE_PERMISSION = 'ops:kyc:decide' satisfies Permission

/**
 * Why an action is not open, as stable codes. They are checked in this
 * order, and the first that applies is the answer.
 */
export const KYC_GATE_REASONS = [
  /** The application does not wait for a reviewer. */
  ONBOARDING_ERROR_CODES.not_in_review,
  /** The person's role does not let them decide applications. */
  'KYC_DECIDE_NOT_PERMITTED',
  /** The application is the person's own. */
  ONBOARDING_ERROR_CODES.own_application,
  /** In demo mode: it was made in another visitor's tour. */
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type KycGateReason = (typeof KYC_GATE_REASONS)[number]

export type KycActionAnswer = GateAnswer<KycGateReason>

export type KycActionGate = Gate<KycOpsAction, KycGateReason>

export interface KycGateInput {
  /** The application as it is now. */
  application: { state: ApplicationState }
  /** What the person's roles allow. */
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  /** The user id of the customer who applied. */
  applicantUserId: string
  /**
   * In demo mode only: the journey the application was made in, and the
   * caller's (src/domain/demo/journeys.ts).
   */
  journey?: JourneyCheck
}

/** Why an application that is not in review cannot be decided. */
const NOT_IN_REVIEW_MESSAGES: Record<ApplicationState, string> = {
  draft: 'This application is not waiting for a reviewer.',
  submitted: 'This application is not waiting for a reviewer.',
  hosted_check: 'This application is not waiting for a reviewer.',
  checking: 'This application is not waiting for a reviewer.',
  needs_info: 'This application is not waiting for a reviewer.',
  in_review: 'This application is not waiting for a reviewer.',
  approved: 'This application was approved already. It is decided once.',
  rejected: 'This application was rejected already. It is decided once.',
  expired: 'This application ran out of time. There is nothing to decide.',
}

/** The sentence for a reason, for an application in the given state. */
export function kycGateMessage(
  reason: KycGateReason,
  state: ApplicationState
): string {
  switch (reason) {
    case 'KYC_APPLICATION_NOT_IN_REVIEW':
      return NOT_IN_REVIEW_MESSAGES[state]
    case 'KYC_DECIDE_NOT_PERMITTED':
      return 'Your role can look at identity reviews but cannot decide them.'
    case 'KYC_OWN_APPLICATION':
      return 'This application is your own. Someone else in ops has to decide it.'
    case 'DEMO_OTHER_TOUR':
      return otherTourMessage('Riley')
  }
}

/**
 * For each action on an application, whether this person may take it
 * now.
 *
 * The rules, in order:
 *
 * 1. The application waits for a reviewer. Any other state is moved on
 *    by the customer, the provider or the background work, or is over.
 * 2. The person holds the permission to decide applications.
 * 3. The person is not the customer who applied. Staff can be customers
 *    too, and nobody decides their own identity check.
 * 4. In demo mode, the person's browser made the application, or the
 *    demo world did.
 *
 * Approve and reject answer the same today. They are asked one by one,
 * so that a rule for one of them only has a place to go.
 */
export function kycActionGate(input: KycGateInput): KycActionGate {
  const message = (reason: KycGateReason) =>
    kycGateMessage(reason, input.application.state)

  return gateOf(KYC_OPS_ACTIONS, () =>
    firstRefusal<KycGateReason>([
      needsState(
        { state: input.application.state, accepted: ['in_review'] },
        'KYC_APPLICATION_NOT_IN_REVIEW',
        message('KYC_APPLICATION_NOT_IN_REVIEW')
      ),
      needsPermission(
        { permissions: input.permissions, permission: KYC_DECIDE_PERMISSION },
        'KYC_DECIDE_NOT_PERMITTED',
        message('KYC_DECIDE_NOT_PERMITTED')
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.applicantUserId },
        'KYC_OWN_APPLICATION',
        message('KYC_OWN_APPLICATION')
      ),
      needsSameTour(input.journey, 'Riley'),
    ])
  )
}
