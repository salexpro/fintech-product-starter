import { isAssetCode, type AssetCode } from '../money/assets'
import type { OutboxEventInput } from '../outbox/events'
import { isReasonCode } from '../shared/reason-code'

/**
 * Screening: the check a movement of money passes before it goes
 * ahead, against sanctions lists and risk rules.
 *
 * This file is the agreement between two parts of the product that are
 * built apart:
 *
 * - A flow that moves money, such as transfers, asks for a decision
 *   and acts on it: go ahead when it is clear, wait when it is held.
 * - The holds module makes the decision, keeps the hold, and tells the
 *   flow when a person has decided it.
 *
 * Neither imports the other. The flow calls `screen` in
 * src/server/compliance/screening.ts and handles the outbox event named
 * below. The holds module supplies the check behind `screen` and
 * appends that event when a hold is decided.
 */

/** The kinds of record that can be screened. The outbox uses the same names. */
export const SCREENING_SUBJECTS = ['transfer'] as const
export type ScreeningSubjectType = (typeof SCREENING_SUBJECTS)[number]

export const SCREENING_DIRECTIONS = [
  /** Money coming to the customer. */
  'in',
  /** Money leaving the customer. */
  'out',
] as const
export type ScreeningDirection = (typeof SCREENING_DIRECTIONS)[number]

export const COUNTERPARTY_KINDS = ['bank_account', 'chain_address'] as const
export type CounterpartyKind = (typeof COUNTERPARTY_KINDS)[number]

/** What is asked to be screened. */
export interface ScreeningRequest {
  /** The record the decision is for. A hold points back at it. */
  subject: { type: ScreeningSubjectType; id: string }
  customerId: string
  direction: ScreeningDirection
  asset: AssetCode
  /** Minor units of the asset. More than zero. */
  amount: bigint
  /**
   * Who is on the other side, when the flow knows: the bank account or
   * the address, by the reference the flow keeps for it. Null when
   * there is none to name.
   */
  counterparty: { kind: CounterpartyKind; reference: string } | null
  /**
   * The name of a person other than the customer who receives a send,
   * when the customer gave one. For the provider only: no hold, log or
   * record of a check keeps it.
   */
  recipientName?: string
}

export type ScreeningDecision =
  /** Nothing stands in the way. The flow goes on. */
  | { outcome: 'clear' }
  /**
   * The movement waits for a person. `holdId` names the hold, and
   * `reason` says why, as a reason code such as SCREENING_AMOUNT_LIMIT.
   * The flow parks its record and goes on when the hold is decided.
   */
  | { outcome: 'hold'; holdId: string; reason: string }

/** Why a request or a decision is not one. Thrown by the checks below. */
export class ScreeningError extends Error {
  override name = 'ScreeningError'
}

const isOneOf = <T extends string>(list: readonly T[], value: unknown) =>
  typeof value === 'string' && (list as readonly string[]).includes(value)

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value !== ''

/**
 * Refuses a request no check could answer. The request often comes
 * from code that read it out of JSON or a row, so each field is checked
 * for what it is, not only for what its type says: a check must never
 * clear a movement it could not have read.
 */
export function assertScreeningRequest(request: ScreeningRequest): void {
  const { subject, counterparty } = request
  if (!isOneOf(SCREENING_SUBJECTS, subject?.type)) {
    throw new ScreeningError(`${subject?.type} is not screened`)
  }
  if (!isText(subject.id) || !isText(request.customerId)) {
    throw new ScreeningError('A screening needs a subject id and a customer')
  }
  if (!isOneOf(SCREENING_DIRECTIONS, request.direction)) {
    throw new ScreeningError(
      `A screening goes ${SCREENING_DIRECTIONS.join(' or ')}`
    )
  }
  if (typeof request.asset !== 'string' || !isAssetCode(request.asset)) {
    throw new ScreeningError(`${String(request.asset)} is not an asset`)
  }
  if (typeof request.amount !== 'bigint' || request.amount <= 0n) {
    throw new ScreeningError(
      'A screening needs an amount above zero, as a bigint of minor units'
    )
  }
  if (counterparty === null) return
  if (typeof counterparty !== 'object') {
    throw new ScreeningError('Pass a counterparty, or null when there is none')
  }
  if (!isOneOf(COUNTERPARTY_KINDS, counterparty.kind)) {
    throw new ScreeningError(
      `A counterparty is a ${COUNTERPARTY_KINDS.join(' or a ')}`
    )
  }
  if (!isText(counterparty.reference)) {
    throw new ScreeningError('A counterparty needs a reference, or pass null')
  }
}

/** Refuses a decision a flow could not act on. */
export function assertScreeningDecision(decision: ScreeningDecision): void {
  if (decision.outcome === 'clear') return
  if (decision.outcome !== 'hold') {
    throw new ScreeningError('A screening decision is clear or hold')
  }
  if (!decision.holdId) throw new ScreeningError('A hold needs an id')
  if (!isReasonCode(decision.reason)) {
    throw new ScreeningError(
      'The reason of a hold is a code in upper snake case, such as SCREENING_AMOUNT_LIMIT'
    )
  }
}

/** How a person can decide a hold. */
export const SCREENING_RESOLUTIONS = [
  /** The movement may go ahead. */
  'released',
  /** The movement is refused. The flow undoes what it had set aside. */
  'rejected',
] as const
export type ScreeningResolution = (typeof SCREENING_RESOLUTIONS)[number]

export function isScreeningResolution(
  value: unknown
): value is ScreeningResolution {
  return (
    typeof value === 'string' &&
    (SCREENING_RESOLUTIONS as readonly string[]).includes(value)
  )
}

export type ScreeningEventType = `${ScreeningSubjectType}.screening.decided`

/**
 * The type of the outbox event that tells a flow its hold was decided:
 * `transfer.screening.decided`. One type for both decisions, which the
 * payload carries.
 *
 * The flow registers a handler for it and reads the decision with
 * screeningEventPayload. The holds module appends it, in the
 * transaction that decides the hold.
 */
export function screeningEventType(
  subjectType: ScreeningSubjectType
): ScreeningEventType {
  return `${subjectType}.screening.decided`
}

/** What a screening event carries: the hold, and how it was decided. */
export interface ScreeningEventPayload {
  holdId: string
  resolution: ScreeningResolution
}

/**
 * The key of a screening event: `hold:<holdId>`. With one event type
 * for both decisions, the outbox keeps one event per hold. A second
 * decision of the same hold, the same or the other way, is not stored:
 * `append` answers `appended: false`, which the holds module can read
 * as "already decided".
 */
export function screeningEventKey(holdId: string): string {
  return `hold:${holdId}`
}

/**
 * The whole event, ready for `append`: on the subject's own aggregate,
 * so it queues behind the subject's other events and is handled in
 * order with them.
 */
export function screeningEvent(input: {
  subject: { type: ScreeningSubjectType; id: string }
  holdId: string
  resolution: ScreeningResolution
}): OutboxEventInput {
  if (!input.holdId) throw new ScreeningError('A hold needs an id')
  if (!isScreeningResolution(input.resolution)) {
    throw new ScreeningError('A hold is released or rejected')
  }
  const payload: ScreeningEventPayload = {
    holdId: input.holdId,
    resolution: input.resolution,
  }
  return {
    aggregateType: input.subject.type,
    aggregateId: input.subject.id,
    type: screeningEventType(input.subject.type),
    key: screeningEventKey(input.holdId),
    payload: { ...payload },
  }
}

/** Reads the payload of a screening event in its handler. */
export function screeningEventPayload(
  payload: Record<string, unknown>
): ScreeningEventPayload {
  const { holdId, resolution } = payload
  if (typeof holdId !== 'string' || holdId === '') {
    throw new ScreeningError('A screening event carries the id of its hold')
  }
  if (!isScreeningResolution(resolution)) {
    throw new ScreeningError(
      'A screening event says whether the hold was released or rejected'
    )
  }
  return { holdId, resolution }
}
