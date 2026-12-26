import type { OutboxEventInput } from '../outbox/events'
import { TRANSFER_AGGREGATE } from './transfer'

/**
 * The outbox events of a transfer. Each one says what happened, and
 * its handler in src/server/transfers does the step that follows.
 *
 * One more event type reaches a transfer from outside this folder:
 * `transfer.screening.decided`, which the holds module appends when a
 * person decides a hold, with the resolution in its payload
 * (src/domain/compliance/screening.ts).
 */
export const TRANSFER_EVENTS = {
  /**
   * The customer asked for a transfer. Next: a deposit is handed to
   * the provider, a withdrawal is screened.
   */
  created: 'transfer.created',
  /**
   * A withdrawal may go out: screening cleared it, or a person
   * released its hold. Next: the payout is handed to the provider.
   */
  cleared: 'transfer.cleared',
  /**
   * The Travel Rule record of a send has a step due: the first one, a
   * question to the provider, or a look at an address the customer
   * removed. Next: src/server/travel-rule/handler.ts.
   */
  travel_rule_due: 'transfer.travel_rule_due',
  /** It is time to ask the provider where a transfer stands. */
  status_due: 'transfer.status_due',
} as const

export type TransferEventType =
  (typeof TRANSFER_EVENTS)[keyof typeof TRANSFER_EVENTS]

/**
 * The key of an event a transfer gets once per round: `name` the first
 * time, and `name:<resumes>` after a person resumed it from parked, so
 * the event of the new round is a new event and not a replay of the
 * one before. The provider's idempotency key does not come from it:
 * that names the transfer and the step (handOverKey in
 * src/server/transfers/handlers.ts).
 */
const onceKey = (name: string, resumes: number) =>
  resumes === 0 ? name : `${name}:${resumes}`

/** A transfer is created once, so its event has one fixed key per round. */
export function transferCreatedEvent(
  transferId: string,
  payload: { requestId?: string } = {},
  resumes = 0
): OutboxEventInput {
  return {
    aggregateType: TRANSFER_AGGREGATE,
    aggregateId: transferId,
    type: TRANSFER_EVENTS.created,
    key: onceKey('created', resumes),
    payload: { ...payload },
  }
}

/**
 * A withdrawal is cleared once, by screening or by a release, so this
 * event has one fixed key per round too.
 */
export function transferClearedEvent(
  transferId: string,
  resumes = 0
): OutboxEventInput {
  return {
    aggregateType: TRANSFER_AGGREGATE,
    aggregateId: transferId,
    type: TRANSFER_EVENTS.cleared,
    key: onceKey('cleared', resumes),
  }
}

/**
 * One event per step of the Travel Rule record. `step` is the number of
 * the step, which the record counts, or `address_removed`.
 *
 * `customerFreezes` is for a step that a person asked for again: how often
 * the account had been frozen by then. A send that a freeze stopped may take
 * this step after all, until the next one (src/server/customers/standing.ts).
 */
export function travelRuleDueEvent(
  transferId: string,
  step: number | 'address_removed',
  customerFreezes?: number
): OutboxEventInput {
  return {
    aggregateType: TRANSFER_AGGREGATE,
    aggregateId: transferId,
    type: TRANSFER_EVENTS.travel_rule_due,
    key: `travel_rule:${step}`,
    ...(customerFreezes === undefined ? {} : { payload: { customerFreezes } }),
  }
}

/** The freezes that a person had seen who asked for this step again, or null. */
export function freezesWhenAskedAgain(
  payload: Record<string, unknown>
): number | null {
  const { customerFreezes } = payload
  return typeof customerFreezes === 'number' ? customerFreezes : null
}

/**
 * One event per status check, keyed by the number of the check. A
 * transfer a person sent back from `parked` counts its checks from one
 * again, so from then on the key also carries how often it was
 * resumed: the checks of a new round never share a key, and an event
 * id, with the checks of an earlier one.
 */
export function statusDueEvent(
  transferId: string,
  attempt: number,
  resumes = 0
): OutboxEventInput {
  return {
    aggregateType: TRANSFER_AGGREGATE,
    aggregateId: transferId,
    type: TRANSFER_EVENTS.status_due,
    key: resumes === 0 ? `check:${attempt}` : `check:${resumes}.${attempt}`,
    payload: { attempt },
  }
}

/** Reads the number of the check from the payload of a status event. */
export function statusDueAttempt(payload: Record<string, unknown>): number {
  const { attempt } = payload
  if (
    typeof attempt !== 'number' ||
    !Number.isInteger(attempt) ||
    attempt < 1
  ) {
    throw new RangeError('A status event carries the number of its check')
  }
  return attempt
}
