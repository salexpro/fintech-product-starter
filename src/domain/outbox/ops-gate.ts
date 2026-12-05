import type { Permission } from '../authz/permissions'
import {
  DEMO_JOURNEY_CODES,
  otherTourMessage,
  type JourneyCheck,
} from '../demo/journeys'
import {
  firstRefusal,
  gateOf,
  needsPermission,
  needsSameTour,
  needsState,
  type Gate,
  type GateAnswer,
  type GateRule,
} from '../ops/gate'
import {
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
  type OutboxStatus,
} from './events'

/**
 * What a member of staff may do to background work from the ops
 * console, and for each thing they may not, why: requeue a dead event,
 * and turn a switch on or off. One pure function per record answers,
 * on the same rules for both, and two places ask:
 *
 * - The server, before it requeues or sets a switch. A refusal there is
 *   final.
 * - The outbox screen, to show each button disabled with its reason
 *   instead of a button that fails after a click.
 *
 * The answer has the shape every action of the console shares
 * (src/domain/ops/gate.ts).
 */

/** The permission that lets a person requeue events and set switches. */
export const OUTBOX_MANAGE_PERMISSION = 'ops:outbox:manage' satisfies Permission

/** The codes the API refuses an outbox action with. */
export const OUTBOX_OPS_ERROR_CODES = {
  /** Only a dead event can be requeued. */
  event_not_dead: 'OUTBOX_EVENT_NOT_DEAD',
  /** No handler takes the event's type, so it would wait for ever. */
  event_not_handled: 'OUTBOX_EVENT_NOT_HANDLED',
  /** No switch of that name exists in this version of the code. */
  switch_unknown: 'OUTBOX_SWITCH_UNKNOWN',
} as const

/** What can be done to an event. */
export const OUTBOX_EVENT_ACTIONS = ['requeue'] as const
export type OutboxEventAction = (typeof OUTBOX_EVENT_ACTIONS)[number]

/** What can be done to a switch: set it on or off. */
export const OUTBOX_SWITCH_ACTIONS = ['set'] as const
export type OutboxSwitchAction = (typeof OUTBOX_SWITCH_ACTIONS)[number]

/** The reason a person's role does not allow a change to background work. */
const NOT_PERMITTED = 'OUTBOX_MANAGE_NOT_PERMITTED'

/**
 * Why an event cannot be requeued, as stable codes, in the order they
 * are checked.
 */
export const OUTBOX_EVENT_GATE_REASONS = [
  OUTBOX_OPS_ERROR_CODES.event_not_dead,
  OUTBOX_OPS_ERROR_CODES.event_not_handled,
  NOT_PERMITTED,
  /** In demo mode: its record was made in another visitor's tour. */
  DEMO_JOURNEY_CODES.other_tour,
] as const
export type OutboxEventGateReason = (typeof OUTBOX_EVENT_GATE_REASONS)[number]

/**
 * Why a switch cannot be set, as stable codes, in the order they are
 * checked.
 */
export const OUTBOX_SWITCH_GATE_REASONS = [
  OUTBOX_OPS_ERROR_CODES.switch_unknown,
  NOT_PERMITTED,
] as const
export type OutboxSwitchGateReason = (typeof OUTBOX_SWITCH_GATE_REASONS)[number]

export type OutboxGateReason = OutboxEventGateReason | OutboxSwitchGateReason

export type OutboxEventGate = Gate<OutboxEventAction, OutboxEventGateReason>
export type OutboxSwitchGate = Gate<OutboxSwitchAction, OutboxSwitchGateReason>
export type OutboxEventActionAnswer = GateAnswer<OutboxEventGateReason>
export type OutboxSwitchActionAnswer = GateAnswer<OutboxSwitchGateReason>

const STATUS_WORDS: Record<OutboxStatus, string> = {
  pending: 'waiting for its next attempt',
  processing: 'being handled now',
  done: 'done',
  dead: 'dead',
}

/** The sentence for a reason. An event's status makes it precise. */
export function outboxGateMessage(
  reason: OutboxGateReason,
  status?: OutboxStatus
): string {
  switch (reason) {
    case 'OUTBOX_EVENT_NOT_DEAD':
      return status && status !== 'dead'
        ? `Only a dead event can be requeued. This one is ${STATUS_WORDS[status]}.`
        : 'Only a dead event can be requeued.'
    case 'OUTBOX_EVENT_NOT_HANDLED':
      return 'This version has no handler for its type, so it would wait for ever. Release one first.'
    case 'OUTBOX_SWITCH_UNKNOWN':
      return 'There is no switch with this name.'
    case 'OUTBOX_MANAGE_NOT_PERMITTED':
      return 'Your role can look at background work but cannot change it.'
    case 'DEMO_OTHER_TOUR':
      return otherTourMessage('Morgan')
  }
}

/**
 * Every switch the code knows: the emergency stop, and one pause for
 * each event type that has a handler. Only these can be set.
 */
export function knownSwitchKeys(handlerTypes: readonly string[]): string[] {
  return [OUTBOX_PAUSED_SWITCH, ...handlerTypes.map(handlerPausedSwitch)]
}

const permissionRule = (
  permissions: readonly Permission[]
): GateRule<typeof NOT_PERMITTED> =>
  needsPermission(
    { permissions, permission: OUTBOX_MANAGE_PERMISSION },
    NOT_PERMITTED,
    outboxGateMessage(NOT_PERMITTED)
  )

export interface OutboxEventGateInput {
  /**
   * The event as it is now, and whether this version of the code has a
   * handler for its type.
   */
  event: { status: OutboxStatus; handled: boolean }
  /** What the person's roles allow. */
  permissions: readonly Permission[]
  /**
   * In demo mode only: the journey the event's record was made in, and
   * the caller's (src/domain/demo/journeys.ts).
   */
  journey?: JourneyCheck
}

/**
 * Whether this person may requeue this event now. The rules, in order:
 *
 * 1. The event is dead. Any other event will run again by itself, or
 *    has run.
 * 2. A handler takes its type. A drain never claims an event without
 *    one, so a requeue would leave it pending for ever.
 * 3. The person holds the permission to manage background work.
 * 4. In demo mode, the caller's browser holds the journey of the
 *    event's record: a transfer, an order, a conversion or an identity
 *    application one visitor made is not requeued by another as
 *    Morgan. An event of any other record has no journey.
 *
 * An event of the person's own customer records never reaches the
 * gate: the route answers 404 for it first, as for an id that names
 * nothing (eventNotAboutViewer in src/server/ops/own-records.ts). A
 * switch belongs to no customer. So no rule here asks whose it is.
 */
export function outboxEventGate(input: OutboxEventGateInput): OutboxEventGate {
  return gateOf(OUTBOX_EVENT_ACTIONS, () =>
    firstRefusal<OutboxEventGateReason>([
      needsState(
        { state: input.event.status, accepted: ['dead'] },
        'OUTBOX_EVENT_NOT_DEAD',
        outboxGateMessage('OUTBOX_EVENT_NOT_DEAD', input.event.status)
      ),
      {
        passes: input.event.handled,
        reason: 'OUTBOX_EVENT_NOT_HANDLED',
        message: outboxGateMessage('OUTBOX_EVENT_NOT_HANDLED'),
      },
      permissionRule(input.permissions),
      needsSameTour(input.journey, 'Morgan'),
    ])
  )
}

export interface OutboxSwitchGateInput {
  /** The name of the switch. */
  key: string
  /** The switches the code knows, from knownSwitchKeys. */
  knownKeys: readonly string[]
  permissions: readonly Permission[]
}

/**
 * Whether this person may set this switch now. The rules, in order:
 *
 * 1. The code knows the switch. A key nothing reads would be a switch
 *    that seems to do something and does nothing.
 * 2. The person holds the permission to manage background work.
 *
 * Setting a switch to the value it has is allowed and recorded, like
 * any other change.
 */
export function outboxSwitchGate(
  input: OutboxSwitchGateInput
): OutboxSwitchGate {
  return gateOf(OUTBOX_SWITCH_ACTIONS, () =>
    firstRefusal<OutboxSwitchGateReason>([
      {
        passes: input.knownKeys.includes(input.key),
        reason: 'OUTBOX_SWITCH_UNKNOWN',
        message: outboxGateMessage('OUTBOX_SWITCH_UNKNOWN'),
      },
      permissionRule(input.permissions),
    ])
  )
}

/**
 * Why a person requeues a dead event, from a fixed list. The note is
 * stored in the audit log, which cannot be edited, so it is never free
 * text.
 */
export const OUTBOX_REQUEUE_NOTES = [
  'FIX_RELEASED',
  'PROVIDER_RECOVERED',
  'DATA_CORRECTED',
  'CAUSE_PASSED',
] as const
export type OutboxRequeueNote = (typeof OUTBOX_REQUEUE_NOTES)[number]

export const OUTBOX_REQUEUE_NOTE_LABELS: Record<OutboxRequeueNote, string> = {
  FIX_RELEASED: 'A fix for its handler was released',
  PROVIDER_RECOVERED: 'The provider answers again',
  DATA_CORRECTED: 'The record it needs was corrected',
  CAUSE_PASSED: 'What made it fail has passed',
}

/** Why a person turns a switch on or off, from a fixed list. */
export const OUTBOX_SWITCH_NOTES = [
  'HANDLERS_DOING_HARM',
  'PROVIDER_FAILING',
  'PLANNED_WORK',
  'CAUSE_FIXED',
  'PLANNED_WORK_DONE',
] as const
export type OutboxSwitchNote = (typeof OUTBOX_SWITCH_NOTES)[number]

export const OUTBOX_SWITCH_NOTE_LABELS: Record<OutboxSwitchNote, string> = {
  HANDLERS_DOING_HARM: 'Handlers are doing harm',
  PROVIDER_FAILING: 'A provider is failing or answering nonsense',
  PLANNED_WORK: 'Planned work on the system',
  CAUSE_FIXED: 'The cause is fixed',
  PLANNED_WORK_DONE: 'The planned work is done',
}

/** The notes that fit turning a switch on, and turning it off. */
export const OUTBOX_SWITCH_NOTES_FOR = {
  on: ['HANDLERS_DOING_HARM', 'PROVIDER_FAILING', 'PLANNED_WORK'],
  off: ['CAUSE_FIXED', 'PLANNED_WORK_DONE'],
} as const satisfies Record<'on' | 'off', readonly OutboxSwitchNote[]>

/** Whether a note fits setting a switch to this value. */
export function switchNoteFits(
  note: OutboxSwitchNote,
  value: boolean
): boolean {
  return (
    OUTBOX_SWITCH_NOTES_FOR[value ? 'on' : 'off'] as readonly OutboxSwitchNote[]
  ).includes(note)
}
