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
import { timeLeftText } from '../orders/ops-gate'
import {
  CONVERSION_POLLING_MAX_AGE_MS,
  type ConversionState,
} from './conversion'

/**
 * What a person in ops may do with a conversion, and for each thing
 * they may not, why (src/domain/ops/gate.ts).
 *
 * There is one action. A submitted conversion is polled for
 * CONVERSION_POLLING_MAX_AGE_MS from `polling_since`. One still
 * submitted then is left for a person, and the sweeper counts it as
 * stuck. Once the cause is fixed, the person has polling take it up
 * again, for another day from now. It moves no money: only the issuer's
 * answer does, through the same handler as before.
 *
 * The outbox handles the events of a conversion one at a time, and a
 * poll waits behind every unfinished event before it. So a poll queued
 * behind a dead event would never run, and one queued behind an event
 * still being tried would run right after it. The gate refuses both,
 * and says what to do instead.
 */

/** What a person can do with a conversion. */
export const CONVERSION_OPS_ACTIONS = ['pollAgain'] as const
export type ConversionOpsAction = (typeof CONVERSION_OPS_ACTIONS)[number]

/**
 * The permission that lets a person act on a conversion. Conversions
 * are one area with orders, so they share it.
 */
export const CONVERSION_RESOLVE_PERMISSION =
  'ops:orders:resolve' satisfies Permission

/** The codes the API refuses an ops action on a conversion with. */
export const CONVERSION_OPS_ERROR_CODES = {
  /** The conversion is not waiting for the issuer: locked or final. */
  not_submitted: 'CONVERSION_NOT_SUBMITTED',
  /** A dead event holds the conversion back. It needs a requeue first. */
  held_back: 'CONVERSION_HELD_BACK',
  /** An event of the conversion is still being tried. */
  check_running: 'CONVERSION_CHECK_RUNNING',
  /** The sweeper still asks the issuer about the conversion. */
  still_polled: 'CONVERSION_STILL_POLLED',
  /** The conversion belongs to the person who would act. */
  own_customer: 'CONVERSION_OWN_CUSTOMER',
} as const

/**
 * Why the action is not open, as stable codes. They are checked in
 * this order, and the first that applies is the answer.
 */
export const CONVERSION_GATE_REASONS = [
  CONVERSION_OPS_ERROR_CODES.not_submitted,
  CONVERSION_OPS_ERROR_CODES.held_back,
  CONVERSION_OPS_ERROR_CODES.check_running,
  CONVERSION_OPS_ERROR_CODES.still_polled,
  /** The person's role does not let them act on conversions. */
  'CONVERSION_RESOLVE_NOT_PERMITTED',
  CONVERSION_OPS_ERROR_CODES.own_customer,
  /** In demo mode: it was made in another visitor's tour. */
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type ConversionGateReason = (typeof CONVERSION_GATE_REASONS)[number]

export type ConversionOpsAnswer = GateAnswer<ConversionGateReason>

export type ConversionOpsGate = Gate<ConversionOpsAction, ConversionGateReason>

/**
 * Why a person has polling take a conversion up again, from a fixed
 * list. It is stored in the audit row of the action.
 */
export const CONVERSION_POLL_NOTES = [
  /** The issuer said the request is still being worked on. */
  'ISSUER_STILL_WORKING',
  /** An outage at the issuer is over. */
  'ISSUER_OUTAGE_OVER',
  /** What stopped the polls, such as a bug, is fixed. */
  'CAUSE_FIXED',
] as const
export type ConversionPollNote = (typeof CONVERSION_POLL_NOTES)[number]

export const CONVERSION_POLL_NOTE_LABELS: Record<ConversionPollNote, string> = {
  ISSUER_STILL_WORKING: 'The issuer says it is still working on it',
  ISSUER_OUTAGE_OVER: 'An outage at the issuer is over',
  CAUSE_FIXED: 'What stopped the checks is fixed',
}

export interface ConversionGateInput {
  /** The conversion as it is now. */
  conversion: { state: ConversionState; pollingSince: Date | null }
  /**
   * Its outbox events, read with the sweeper's own conditions: whether
   * one is dead, and whether any is not done yet, the dead ones among
   * them.
   */
  events: { dead: boolean; unfinished: boolean }
  /** The app's clock: the one the sweeper decides with. */
  now: Date
  /** What the person's roles allow. */
  permissions: readonly Permission[]
  /** The user id of the person who would act. */
  actorId: string
  /** The user id of the customer the conversion belongs to. */
  customerUserId: string | null
  /**
   * In demo mode only: the journey the conversion was made in, and the
   * caller's (src/domain/demo/journeys.ts).
   */
  journey?: JourneyCheck
}

/**
 * When the sweeper stops asking the issuer about a conversion, or null
 * before polling has started.
 */
export function conversionPollingEndsAt(conversion: {
  pollingSince: Date | null
}): Date | null {
  return conversion.pollingSince
    ? new Date(
        conversion.pollingSince.getTime() + CONVERSION_POLLING_MAX_AGE_MS
      )
    : null
}

/**
 * Whether the sweeper has stopped asking about the conversion. The
 * same comparison as the sweeper's: one with `polling_since` at or
 * before `now - CONVERSION_POLLING_MAX_AGE_MS` is no longer polled.
 */
export function isPastConversionPolling(
  conversion: { pollingSince: Date | null },
  now: Date
): boolean {
  const endsAt = conversionPollingEndsAt(conversion)
  return endsAt !== null && endsAt.getTime() <= now.getTime()
}

const NOT_SUBMITTED_MESSAGES: Record<
  Exclude<ConversionState, 'submitted'>,
  string
> = {
  locked:
    'The issuer has not taken this conversion yet. If its first event died, requeue it.',
  confirmed:
    'This conversion is confirmed. There is nothing to ask the issuer.',
  failed: 'This conversion failed. There is nothing to ask the issuer.',
}

/** The sentence for a reason, for a conversion in the given state. */
export function conversionGateMessage(
  reason: ConversionGateReason,
  input: Pick<ConversionGateInput, 'conversion' | 'now'>
): string {
  const { state } = input.conversion
  switch (reason) {
    case 'CONVERSION_NOT_SUBMITTED':
      return state === 'submitted'
        ? 'This conversion is not waiting for the issuer.'
        : NOT_SUBMITTED_MESSAGES[state]
    case 'CONVERSION_HELD_BACK':
      return 'A dead event holds this conversion back. Requeue its event from the outbox first.'
    case 'CONVERSION_CHECK_RUNNING':
      return 'A check of this conversion is still running. Wait for it to end.'
    case 'CONVERSION_STILL_POLLED': {
      const endsAt = conversionPollingEndsAt(input.conversion)
      return endsAt === null
        ? 'The issuer has not been asked about this conversion yet.'
        : `The issuer is still asked about this conversion. That stops in ${timeLeftText(endsAt.getTime() - input.now.getTime())}.`
    }
    case 'CONVERSION_RESOLVE_NOT_PERMITTED':
      return 'Your role can look at conversions but cannot have the issuer asked again.'
    case 'CONVERSION_OWN_CUSTOMER':
      return 'This conversion is about your own account. Someone else in ops has to have the issuer asked again.'
    case 'DEMO_OTHER_TOUR':
      return otherTourMessage('Morgan')
  }
}

/**
 * For each action on a conversion, whether this person may take it
 * now.
 *
 * The rules, in order:
 *
 * 1. The conversion is submitted: the issuer has the request and has
 *    not said how it ended. A locked one waits for its first event, and
 *    a final one has nothing left to ask.
 * 2. No event of it is dead. A poll would wait behind a dead event
 *    forever: the event is requeued first.
 * 3. No event of it is still being tried. The check under way may end
 *    the conversion, and a poll queued now would run right after it.
 * 4. The sweeper has stopped asking: polling started
 *    CONVERSION_POLLING_MAX_AGE_MS ago or more. Until then the answer
 *    says how long that has left.
 * 5. The person holds the permission.
 * 6. The person is not the customer the conversion belongs to.
 * 7. In demo mode, the person's browser made the conversion, or the
 *    demo world did.
 */
export function conversionOpsGate(
  input: ConversionGateInput
): ConversionOpsGate {
  const message = (reason: ConversionGateReason) =>
    conversionGateMessage(reason, input)

  return gateOf(CONVERSION_OPS_ACTIONS, () =>
    firstRefusal<ConversionGateReason>([
      needsState(
        { state: input.conversion.state, accepted: ['submitted'] },
        'CONVERSION_NOT_SUBMITTED',
        message('CONVERSION_NOT_SUBMITTED')
      ),
      {
        passes: !input.events.dead,
        reason: 'CONVERSION_HELD_BACK',
        message: message('CONVERSION_HELD_BACK'),
      },
      {
        passes: !input.events.unfinished,
        reason: 'CONVERSION_CHECK_RUNNING',
        message: message('CONVERSION_CHECK_RUNNING'),
      },
      {
        passes: isPastConversionPolling(input.conversion, input.now),
        reason: 'CONVERSION_STILL_POLLED',
        message: message('CONVERSION_STILL_POLLED'),
      },
      needsPermission(
        {
          permissions: input.permissions,
          permission: CONVERSION_RESOLVE_PERMISSION,
        },
        'CONVERSION_RESOLVE_NOT_PERMITTED',
        message('CONVERSION_RESOLVE_NOT_PERMITTED')
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.customerUserId },
        'CONVERSION_OWN_CUSTOMER',
        message('CONVERSION_OWN_CUSTOMER')
      ),
      needsSameTour(input.journey, 'Morgan'),
    ])
  )
}
