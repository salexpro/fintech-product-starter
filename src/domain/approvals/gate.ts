import type { Permission } from '../authz/permissions'
import {
  DEMO_JOURNEY_CODES,
  otherTourMessage,
  type JourneyCheck,
} from '../demo/journeys'
import {
  firstRefusal,
  needsPermission,
  needsSameTour,
  needsState,
  type Gate,
} from '../ops/gate'
import { APPROVAL_ERROR_CODES, type ApprovalState } from './request'

/**
 * Whether a person may approve or decline a request, and if not, why.
 * The server asks it before it acts, and the screen shows each button
 * with its answer (src/domain/ops/gate.ts).
 *
 * The person who asked may close their own request, which withdraws it.
 * They may never approve it.
 */
export const APPROVAL_DECIDE_PERMISSION =
  'ops:approvals:decide' satisfies Permission

export const APPROVAL_DECISIONS = ['approve', 'decline'] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

/** In the order they are checked. */
export const APPROVAL_GATE_REASONS = [
  APPROVAL_ERROR_CODES.closed,
  APPROVAL_ERROR_CODES.expired,
  'APPROVAL_DECIDE_NOT_PERMITTED',
  APPROVAL_ERROR_CODES.own_request,
  APPROVAL_ERROR_CODES.own_account,
  APPROVAL_ERROR_CODES.subject_changed,
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type ApprovalGateReason = (typeof APPROVAL_GATE_REASONS)[number]

export const APPROVAL_GATE_MESSAGES: Record<ApprovalGateReason, string> = {
  APPROVAL_CLOSED: 'This request has ended already.',
  APPROVAL_EXPIRED: 'This request ran out of time. Ask again.',
  APPROVAL_DECIDE_NOT_PERMITTED:
    'Your role can look at requests but cannot decide them.',
  APPROVAL_OWN_REQUEST: 'You asked for this. Someone else has to approve it.',
  APPROVAL_OWN_ACCOUNT:
    'This request is about your own roles. Someone else has to approve it.',
  APPROVAL_SUBJECT_CHANGED:
    'The record changed after the request was made. Look at the record, and ask again if it is still right.',
  DEMO_OTHER_TOUR: otherTourMessage('Riley'),
}

export interface ApprovalGateInput {
  request: {
    state: ApprovalState
    expiresAt: Date
    requestedBy: string
    /** The user the request is about: a customer, or whose roles change. */
    aboutUserId: string
  }
  /** Whether the record is still what the request was made for. */
  subjectUnchanged: boolean
  permissions: readonly Permission[]
  actorId: string
  now: Date
  /** In demo mode only: the journey of the record, and the caller's. */
  journey?: JourneyCheck
}

export type ApprovalActionGate = Gate<ApprovalDecision, ApprovalGateReason>

export function approvalGate(input: ApprovalGateInput): ApprovalActionGate {
  const { request, actorId } = input
  const rule = (passes: boolean, reason: ApprovalGateReason) => ({
    passes,
    reason,
    message: APPROVAL_GATE_MESSAGES[reason],
  })
  const pending = needsState<ApprovalState, ApprovalGateReason>(
    { state: request.state, accepted: ['pending'] },
    'APPROVAL_CLOSED',
    APPROVAL_GATE_MESSAGES.APPROVAL_CLOSED
  )
  const permitted = needsPermission<ApprovalGateReason>(
    {
      permissions: input.permissions,
      permission: APPROVAL_DECIDE_PERMISSION,
    },
    'APPROVAL_DECIDE_NOT_PERMITTED',
    APPROVAL_GATE_MESSAGES.APPROVAL_DECIDE_NOT_PERMITTED
  )
  const sameTour = needsSameTour(input.journey, 'Riley')
  return {
    approve: firstRefusal<ApprovalGateReason>([
      pending,
      rule(
        request.expiresAt.getTime() > input.now.getTime(),
        'APPROVAL_EXPIRED'
      ),
      permitted,
      rule(actorId !== request.requestedBy, 'APPROVAL_OWN_REQUEST'),
      rule(actorId !== request.aboutUserId, 'APPROVAL_OWN_ACCOUNT'),
      rule(input.subjectUnchanged, 'APPROVAL_SUBJECT_CHANGED'),
      sameTour,
    ]),
    decline: firstRefusal<ApprovalGateReason>([pending, permitted, sameTour]),
  }
}
