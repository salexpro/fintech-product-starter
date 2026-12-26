/**
 * The outbox: events written in the same transaction as the change they
 * describe, and handled afterwards by a drain.
 */
export const OUTBOX_STATUSES = [
  /** Waiting for a drain, or for its next attempt. */
  'pending',
  /** Claimed by a worker, waiting for its handler or in its handler. */
  'processing',
  /** Handled. */
  'done',
  /** Gave up after the last attempt. Needs a person. */
  'dead',
] as const
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number]

/**
 * A failing event is tried this many times before it is marked dead. An
 * attempt is a handler run that started, whether it failed or its worker
 * stopped during it.
 *
 * With the default backoff the waits between them add up to between
 * about one hour and two hours (retryWindowMs in backoff.ts), so a
 * provider outage of an hour does not end in a dead event and money
 * held in place until a person requeues it. A handler can ask for
 * another number when it registers.
 */
export const DEFAULT_MAX_ATTEMPTS = 33

/**
 * Thrown by a handler whose time has not come: the event goes back in the
 * queue until then, as if nobody had taken it. No attempt is counted, so a
 * long wait never ends in a dead event, and an event that never ran still
 * reads as one. Whatever the handler wrote is undone.
 *
 * The handler has to ask again when it runs. The clocks of the app and the
 * database may differ, and what it waits for may have moved.
 */
export class NotYetError extends Error {
  override name = 'NotYetError'

  constructor(
    /** From when it is worth running again, by the clock of the app. */
    readonly until: Date,
    why: string
  ) {
    super(why)
  }
}

/**
 * How old a claim that no running handler holds must be before another
 * drain takes it back. Counted from the claim, and from the start of
 * the run once the handler has started. Its attempt counts only if its
 * handler had started.
 */
export const STALE_CLAIM_MS = 2 * 60_000

/** Turns every drain off. */
export const OUTBOX_PAUSED_SWITCH = 'outbox_paused'

const HANDLER_PAUSED_PREFIX = 'outbox_handler_paused:'

/** Turns the handler of one event type off. */
export function handlerPausedSwitch(type: string) {
  return `${HANDLER_PAUSED_PREFIX}${type}`
}

/** The event type a handler switch is for, or null for any other key. */
export function pausedHandlerOf(switchKey: string): string | null {
  return switchKey.startsWith(HANDLER_PAUSED_PREFIX)
    ? switchKey.slice(HANDLER_PAUSED_PREFIX.length)
    : null
}

export interface OutboxEventInput {
  /** The kind of record the event is about: transfer, order. */
  aggregateType: string
  aggregateId: string
  /** What happened, as dotted lowercase words: transfer.created. */
  type: string
  /**
   * What makes this event unique for its aggregate and type, such as an
   * attempt number or a state. The event id is derived from aggregate,
   * type and key, so appending the same event twice stores it once.
   */
  key: string
  /** JSON data for the handler. Amounts go in as decimal strings. */
  payload?: Record<string, unknown>
}

const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/

export function isEventType(value: string) {
  return value.length <= 96 && EVENT_TYPE_PATTERN.test(value)
}

/**
 * The text an event id is derived from. JSON keeps the parts apart, so
 * ("a:b", "c") and ("a", "b:c") never collide.
 */
export function eventIdentity(input: OutboxEventInput): string {
  return JSON.stringify([
    input.aggregateType,
    input.aggregateId,
    input.type,
    input.key,
  ])
}

/** The advisory lock a drain takes while it handles an aggregate's event. */
export function aggregateLockKey(aggregateType: string, aggregateId: string) {
  return `outbox:${JSON.stringify([aggregateType, aggregateId])}`
}

/** Whether an event has run before, and may have been lost on the way. */
export const ranBefore = ({
  attempt,
  requeues,
}: {
  attempt: number
  requeues: number
}): boolean => attempt > 1 || requeues > 0
