import type { Permission } from '../authz/permissions'
import {
  firstRefusal,
  gateOf,
  needsAnotherPerson,
  needsPermission,
  type Gate,
} from '../ops/gate'
import { LEVEL_LABELS, LIMIT_LEVELS, type LimitLevel } from './levels'

/**
 * Whether a member of staff may put a customer on a level, and if not,
 * why. The server asks it before it acts, and the screen shows each button
 * with its answer (src/domain/ops/gate.ts). Whether a raise takes a second
 * person is in src/domain/approvals/policy.ts.
 */
export const LEVEL_CHANGE_PERMISSION = 'ops:limits:change' satisfies Permission

/** The codes the API answers with when a change of level is refused. */
export const LEVEL_ERROR_CODES = {
  /** The customer is on this level now. */
  unchanged: 'LEVEL_UNCHANGED',
  /** It is the caller's own customer account. */
  own_customer: 'LEVEL_OWN_CUSTOMER',
} as const

/** In the order they are checked. */
export const LEVEL_GATE_REASONS = [
  LEVEL_ERROR_CODES.unchanged,
  /** The person's role does not let them change limits. */
  'LEVEL_CHANGE_NOT_PERMITTED',
  LEVEL_ERROR_CODES.own_customer,
] as const
export type LevelGateReason = (typeof LEVEL_GATE_REASONS)[number]

export type LevelGate = Gate<LimitLevel, LevelGateReason>

export function levelGate(input: {
  /** The level the customer is on now, whoever or whatever put them there. */
  level: LimitLevel
  permissions: readonly Permission[]
  actorId: string
  customerUserId: string
}): LevelGate {
  return gateOf(LIMIT_LEVELS, (to) =>
    firstRefusal<LevelGateReason>([
      {
        passes: to !== input.level,
        reason: 'LEVEL_UNCHANGED',
        message: `This customer is on the level ${LEVEL_LABELS[to]} already.`,
      },
      needsPermission(
        { permissions: input.permissions, permission: LEVEL_CHANGE_PERMISSION },
        'LEVEL_CHANGE_NOT_PERMITTED',
        'Your role can look at limits but cannot change them.'
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.customerUserId },
        'LEVEL_OWN_CUSTOMER',
        'These are your own limits. Someone else in ops has to change them.'
      ),
    ])
  )
}

/** Why a level was changed, from a fixed list. Kept as codes. */
export const LEVEL_NOTES = [
  'FUNDS_CONFIRMED',
  'LONG_HISTORY',
  'CUSTOMER_REQUEST',
  'UNUSUAL_ACTIVITY',
  'REVIEW_OVERDUE',
] as const
export type LevelNote = (typeof LEVEL_NOTES)[number]

export const LEVEL_NOTE_LABELS: Record<LevelNote, string> = {
  FUNDS_CONFIRMED: 'Income or funds confirmed',
  LONG_HISTORY: 'A long history without problems',
  CUSTOMER_REQUEST: 'The customer asked for it',
  UNUSUAL_ACTIVITY: 'Unusual activity',
  REVIEW_OVERDUE: 'A review is overdue',
}

/**
 * The notes that fit a change. That the customer asked is a reason to let
 * less through and never one to let more: a thief asks for that too.
 */
export function levelNotesFor(
  from: LimitLevel,
  to: LimitLevel
): readonly LevelNote[] {
  return LIMIT_LEVELS.indexOf(to) > LIMIT_LEVELS.indexOf(from)
    ? ['FUNDS_CONFIRMED', 'LONG_HISTORY']
    : ['CUSTOMER_REQUEST', 'UNUSUAL_ACTIVITY', 'REVIEW_OVERDUE']
}
