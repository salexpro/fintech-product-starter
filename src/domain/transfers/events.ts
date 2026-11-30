import type { OutboxEventInput } from '../outbox/events'
import { TRANSFER_AGGREGATE } from './transfer'

/**
 * The outbox events of a transfer. Each one says what happened, and
 * its handler in src/server/transfers does the step that follows.
 *
 * Two more event types reach a transfer from outside this folder: the
 * screening events `transfer.screening.released` and
 * `transfer.screening.rejected`, which the holds module appends when a
 * person decides a hold (src/domain/compliance/screening.ts).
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
  /** It is time to ask the provider where a transfer stands. */
  status_due: 'transfer.status_due',
} as const

export type TransferEventType =
  (typeof TRANSFER_EVENTS)[keyof typeof TRANSFER_EVENTS]

/** A transfer is created once, so its event has one fixed key. */
export function transferCreatedEvent(
  transferId: string,
  payload: { requestId?: string } = {}
): OutboxEventInput {
  return {
    aggregateType: TRANSFER_AGGREGATE,
    aggregateId: transferId,
    type: TRANSFER_EVENTS.created,
    key: 'created',
    payload: { ...payload },
  }
}

/**
 * A withdrawal is cleared once, by screening or by a release, so this
 * event has one fixed key too. Its id is the idempotency key of the
 * payout, and stays the same however often the handler runs.
 */
export function transferClearedEvent(transferId: string): OutboxEventInput {
  return {
    aggregateType: TRANSFER_AGGREGATE,
    aggregateId: transferId,
    type: TRANSFER_EVENTS.cleared,
    key: 'cleared',
  }
}

/** One event per status check, keyed by the number of the check. */
export function statusDueEvent(
  transferId: string,
  attempt: number
): OutboxEventInput {
  return {
    aggregateType: TRANSFER_AGGREGATE,
    aggregateId: transferId,
    type: TRANSFER_EVENTS.status_due,
    key: `check:${attempt}`,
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
