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
import {
  reasonsFor,
  RESOLVE_REASONS,
  type BreakFacts,
  type BreakState,
  type ResolveReason,
} from './break'

/**
 * Whether a person may end a break, asked for each reason: by the
 * server before it does it, and by the screen to show each button.
 */

export const BREAK_RESOLVE_PERMISSION = 'ops:recon:resolve' satisfies Permission

/** The codes the API answers with when a break refuses a reason. */
export const RECON_ERROR_CODES = {
  not_open: 'RECON_BREAK_NOT_OPEN',
  reason_not_allowed: 'RECON_REASON_NOT_ALLOWED',
  /** No unused line of the bank cancels it, or not the one that was named. */
  no_offset: 'RECON_NO_OFFSET_LINE',
  own_customer: 'RECON_OWN_CUSTOMER',
} as const

export const BREAK_GATE_REASONS = [
  RECON_ERROR_CODES.not_open,
  RECON_ERROR_CODES.reason_not_allowed,
  'RECON_RESOLVE_NOT_PERMITTED',
  RECON_ERROR_CODES.own_customer,
  RECON_ERROR_CODES.no_offset,
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type BreakGateReason = (typeof BREAK_GATE_REASONS)[number]

export const BREAK_GATE_MESSAGES: Record<BreakGateReason, string> = {
  RECON_BREAK_NOT_OPEN: 'This break has ended. Nothing is left to do.',
  RECON_REASON_NOT_ALLOWED: 'This reason does not fit this break.',
  RECON_RESOLVE_NOT_PERMITTED:
    'Your role can look at breaks but cannot end them.',
  RECON_OWN_CUSTOMER:
    'This break is about your own account. Someone else in ops has to end it.',
  RECON_NO_OFFSET_LINE:
    'The bank has booked no unused line of the same amount the other way.',
  DEMO_OTHER_TOUR: otherTourMessage('Morgan'),
}

export interface BreakGateInput {
  break: BreakFacts & { state: BreakState }
  /** Whether the bank has an unused line that cancels it. */
  hasOffset: boolean
  permissions: readonly Permission[]
  actorId: string
  /** The user of the customer it is about. Null when it is about none. */
  customerUserId: string | null
  journey?: JourneyCheck
}

export type BreakActionGate = Gate<ResolveReason, BreakGateReason>

export function resolveAnswer(
  input: BreakGateInput,
  reason: ResolveReason
): GateAnswer<BreakGateReason> {
  const message = (code: BreakGateReason) => BREAK_GATE_MESSAGES[code]
  return firstRefusal<BreakGateReason>([
    needsState(
      { state: input.break.state, accepted: ['open'] },
      'RECON_BREAK_NOT_OPEN',
      message('RECON_BREAK_NOT_OPEN')
    ),
    {
      passes: reasonsFor(input.break).includes(reason),
      reason: 'RECON_REASON_NOT_ALLOWED',
      message: message('RECON_REASON_NOT_ALLOWED'),
    },
    needsPermission(
      { permissions: input.permissions, permission: BREAK_RESOLVE_PERMISSION },
      'RECON_RESOLVE_NOT_PERMITTED',
      message('RECON_RESOLVE_NOT_PERMITTED')
    ),
    needsAnotherPerson(
      { actorId: input.actorId, ownerUserId: input.customerUserId },
      'RECON_OWN_CUSTOMER',
      message('RECON_OWN_CUSTOMER')
    ),
    {
      passes: reason !== 'OFFSET_AT_BANK' || input.hasOffset,
      reason: 'RECON_NO_OFFSET_LINE',
      message: message('RECON_NO_OFFSET_LINE'),
    },
    needsSameTour(input.journey, 'Morgan'),
  ])
}

export const breakActionGate = (input: BreakGateInput): BreakActionGate =>
  gateOf(RESOLVE_REASONS, (reason) => resolveAnswer(input, reason))
