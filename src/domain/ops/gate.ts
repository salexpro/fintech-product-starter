import type { Permission } from '../authz/permissions'
import {
  DEMO_JOURNEY_CODES,
  isSameTour,
  otherTourMessage,
  type DemoStaffName,
  type JourneyCheck,
} from '../demo/journeys'

/**
 * Whether a person may take an action on a record of the ops console,
 * and if not, why.
 *
 * Every action of the console has a gate: one pure function from the
 * record, the person and what their roles allow, to an answer per
 * action. Two places ask it:
 *
 * - The server, before it does the action. A refusal there is final.
 * - The screen, through the record's `actions` in the API, to show each
 *   button disabled with its reason next to it, instead of a button
 *   that fails after a click.
 *
 * Both read the same answer, so the screen never offers what the
 * server would refuse, and never hides what it would allow.
 *
 * A gate is a list of rules, checked in order. The first rule that does
 * not pass is the answer. The helpers below are the rules most actions
 * share: the person holds the permission, the record is in a state the
 * action accepts, and the person is not the customer the record belongs
 * to. A gate adds rules of its own between them where it needs to.
 *
 * In demo mode a gate on a record a customer made asks one more rule,
 * last: the caller's browser made the record (src/domain/demo/journeys.ts).
 */

/** The answer for one action. */
export type GateAnswer<Reason extends string = string> =
  | { allowed: true }
  | {
      allowed: false
      /** Why not, as a stable code. Also the code the API refuses with. */
      reason: Reason
      /** The same, in one short sentence for the person. */
      message: string
    }

/** The answers for every action on one record. */
export type Gate<
  Action extends string,
  Reason extends string = string,
> = Record<Action, GateAnswer<Reason>>

/** One rule: whether it lets the action through, and what to say if not. */
export interface GateRule<Reason extends string> {
  passes: boolean
  reason: Reason
  message: string
}

/** The answer that lets an action through. */
export function allowed(): { allowed: true } {
  return { allowed: true }
}

/** The answer that refuses an action, with its code and its sentence. */
export function refused<Reason extends string>(
  reason: Reason,
  message: string
): GateAnswer<Reason> {
  return { allowed: false, reason, message }
}

/**
 * The answer of a list of rules: the first that does not pass, in the
 * order given, or allowed when every rule passes.
 */
export function firstRefusal<Reason extends string>(
  rules: readonly GateRule<Reason>[]
): GateAnswer<Reason> {
  const refusal = rules.find((rule) => !rule.passes)
  return refusal ? refused(refusal.reason, refusal.message) : allowed()
}

/**
 * The gate of a record: the answer for each action, asked one by one.
 * Actions that answer the same today are still asked apart, so a rule
 * for one of them only has a place to go.
 */
export function gateOf<Action extends string, Reason extends string>(
  actions: readonly Action[],
  answer: (action: Action) => GateAnswer<Reason>
): Gate<Action, Reason> {
  return Object.fromEntries(
    actions.map((action) => [action, answer(action)])
  ) as Gate<Action, Reason>
}

/** Whether the roles of the person allow it. */
export function holdsPermission(
  permissions: readonly Permission[],
  permission: Permission
): boolean {
  return permissions.includes(permission)
}

/** Whether the record is in one of the states the action accepts. */
export function acceptsState<State extends string>(
  state: State,
  accepted: readonly State[]
): boolean {
  return accepted.includes(state)
}

/**
 * Whether the record belongs to the person who would act. Staff can be
 * customers too, and nobody acts on a record of their own money. A
 * record whose customer is not known to be a user belongs to nobody
 * here.
 */
export function isOwnRecord(
  actorId: string,
  ownerUserId: string | null | undefined
): boolean {
  return ownerUserId !== null && ownerUserId !== undefined
    ? actorId === ownerUserId
    : false
}

/** The rule that the person holds a permission. */
export function needsPermission<Reason extends string>(
  input: { permissions: readonly Permission[]; permission: Permission },
  reason: Reason,
  message: string
): GateRule<Reason> {
  return {
    passes: holdsPermission(input.permissions, input.permission),
    reason,
    message,
  }
}

/** The rule that the record is in a state the action accepts. */
export function needsState<State extends string, Reason extends string>(
  input: { state: State; accepted: readonly State[] },
  reason: Reason,
  message: string
): GateRule<Reason> {
  return {
    passes: acceptsState(input.state, input.accepted),
    reason,
    message,
  }
}

/** The rule that the person is not the customer the record belongs to. */
export function needsAnotherPerson<Reason extends string>(
  input: { actorId: string; ownerUserId: string | null | undefined },
  reason: Reason,
  message: string
): GateRule<Reason> {
  return {
    passes: !isOwnRecord(input.actorId, input.ownerUserId),
    reason,
    message,
  }
}

/** The reason of the journey rule, the same in every gate that asks it. */
export type OtherTourReason = typeof DEMO_JOURNEY_CODES.other_tour

/**
 * The rule that, in demo mode, the caller's browser holds the journey
 * the record was made in. It passes outside demo mode, where there is
 * no check, and for a record with no journey. The sentence names the
 * staff person whose role fits the action.
 */
export function needsSameTour(
  journey: JourneyCheck | undefined,
  staff: DemoStaffName
): GateRule<OtherTourReason> {
  return {
    passes: isSameTour(journey),
    reason: DEMO_JOURNEY_CODES.other_tour,
    message: otherTourMessage(staff),
  }
}
