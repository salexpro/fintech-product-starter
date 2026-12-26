import type { Role } from '../authz/roles'
import type { HoldReleaseNote } from '../compliance/holds'
import type { ScreeningDirection } from '../compliance/screening'
import type { LevelNote } from '../limits/level-gate'
import type { LimitLevel } from '../limits/levels'
import type { FreezeReason, UnfreezeReason } from '../customers/freeze'
import type { IdentityRecheck } from '../recovery/second-factor'
import { defineStateMachine } from '../shared/state-machine'
import type { TransferExit, TransferResolveNote } from '../transfers/ops-gate'
import type { TransferState } from '../transfers/states'
import type { TransferKind } from '../transfers/transfer'
import type { TravelRuleApproveNote } from '../travel-rule/ops-gate'

/**
 * A request for a second person's approval: one member of staff asks
 * for an action that moves money, gives staff access, lets a frozen account
 * go on or takes a second factor away, and another one confirms it. Nothing happens to the
 * record until then.
 *
 * What needs one is in policy.ts, and who may confirm it in gate.ts.
 */
export const APPROVAL_AGGREGATE = 'approval_request'

/** The actions a second person can be needed for. Also a CHECK. */
export const APPROVAL_ACTIONS = [
  'hold.release',
  'transfer.resolve',
  'travel_rule.approve',
  'role.grant',
  'level.raise',
  'customer.unfreeze',
  'second_factor.remove',
] as const
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number]

/** The kind of record each action is about, as the audit log names it. */
export const APPROVAL_SUBJECTS = {
  'hold.release': 'screening_hold',
  'transfer.resolve': 'transfer',
  'travel_rule.approve': 'travel_rule_record',
  'role.grant': 'user',
  'level.raise': 'customer',
  'customer.unfreeze': 'customer',
  'second_factor.remove': 'customer',
} as const satisfies Record<ApprovalAction, string>
export type ApprovalSubjectType =
  (typeof APPROVAL_SUBJECTS)[keyof typeof APPROVAL_SUBJECTS]

export const APPROVAL_STATES = [
  /** Waits for a second person. */
  'pending',
  /** Confirmed, and done in the same transaction. */
  'approved',
  /** Someone else said no. */
  'declined',
  /** The person who asked took it back. */
  'withdrawn',
  /** It ran out of time, or the record changed first. */
  'lapsed',
] as const
export type ApprovalState = (typeof APPROVAL_STATES)[number]

export const APPROVAL_LAPSE_REASONS = ['EXPIRED', 'SUBJECT_CHANGED'] as const
export type ApprovalLapseReason = (typeof APPROVAL_LAPSE_REASONS)[number]

export const approvalMachine = defineStateMachine<ApprovalState>({
  name: 'approval request',
  states: APPROVAL_STATES,
  initial: 'pending',
  transitions: { pending: ['approved', 'declined', 'withdrawn', 'lapsed'] },
  terminal: ['approved', 'declined', 'withdrawn', 'lapsed'],
})

/** Long enough for a request of a Friday to survive the weekend. */
export const APPROVAL_LIFETIME_HOURS = 72

export function approvalExpiry(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + APPROVAL_LIFETIME_HOURS * 3_600_000)
}

/** The codes the API answers with when an approval stands in the way. */
export const APPROVAL_ERROR_CODES = {
  /** Someone asked for this record already, and it waits. */
  pending: 'APPROVAL_PENDING',
  /** The request was approved, declined, withdrawn or has lapsed. */
  closed: 'APPROVAL_CLOSED',
  expired: 'APPROVAL_EXPIRED',
  /** The record is no longer what the request was made for. */
  subject_changed: 'APPROVAL_SUBJECT_CHANGED',
  /** The person who asked may no longer take the action. */
  requester_not_permitted: 'APPROVAL_REQUESTER_NOT_PERMITTED',
  /** The person who asked cannot approve it. */
  own_request: 'APPROVAL_OWN_REQUEST',
  /** The request is about the approver's own roles. */
  own_account: 'APPROVAL_OWN_ACCOUNT',
} as const

/**
 * The two people of an action that was approved, for its audit row and
 * its transition. The actor of both rows is the person who approved.
 */
export interface ApprovedRequest {
  approvalId: string
  requestedBy: string
}

/**
 * On an action whose own amount takes one person: what the person who asked
 * had let through alone for this customer in the 24 hours before, as a
 * decimal of dollars. With that it takes two (policy.ts).
 */
export interface AddedUp {
  alone?: string
}

/**
 * What was asked for: the action and the checked body of its route, with
 * the facts its words need. Codes only, never free text.
 */
export type ApprovalAsk =
  | {
      action: 'hold.release'
      payload: AddedUp & {
        direction: ScreeningDirection
        /** Absent in a request from before a release said why. */
        note?: HoldReleaseNote
      }
    }
  | {
      action: 'transfer.resolve'
      payload: AddedUp & {
        to: TransferExit
        note: TransferResolveNote
        kind: TransferKind
        parkedFrom: TransferState
        /** Why it was parked, as a code. */
        reason: string | null
        /** Whether the provider may have the payout already. */
        providerMayHave: boolean | null
        /**
         * For carrying on with a payout: how often the account had been
         * frozen when the customer asked for it, and when this was asked
         * for. A freeze after that ends the request. Absent in one from
         * before it was kept.
         */
        freezes?: { before: number; after: number }
      }
    }
  | {
      action: 'travel_rule.approve'
      payload: AddedUp & { note: TravelRuleApproveNote }
    }
  | { action: 'role.grant'; payload: { before: Role[]; after: Role[] } }
  | {
      action: 'level.raise'
      payload: { before: LimitLevel; after: LimitLevel; note: LevelNote }
    }
  | {
      action: 'customer.unfreeze'
      payload: {
        reason: UnfreezeReason
        /** Why it was frozen, when a person froze it. */
        frozenFor: FreezeReason | null
      }
    }
  | {
      action: 'second_factor.remove'
      payload: {
        /** How the person who asked knows that it is the customer. */
        checked: IdentityRecheck
      }
    }
