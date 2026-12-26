import 'server-only'

import { and, desc, eq, sql } from 'drizzle-orm'

import type { ApprovedRequest } from '~domain/approvals/request'
import { redact } from '~domain/audit/redact'
import {
  HOLD_ACTION_RESOLUTIONS,
  HOLD_AGGREGATE,
  holdMachine,
  isHoldNoteFor,
  maskCounterpartyReference,
  type HoldAction,
  type HoldNote,
  type HoldReason,
} from '~domain/compliance/holds'
import {
  screeningEvent,
  type ScreeningRequest,
} from '~domain/compliance/screening'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { Json } from '~domain/shared/json'
import { writeAudit } from '~server/audit/write'
import type { Executor, Tx } from '~server/db/client'
import { screeningHolds } from '~server/db/schema'
import { append } from '~server/outbox/append'
import { recordTransition } from '~server/transitions/record'

import type { ScreeningContext } from './screening'

export type ScreeningHold = typeof screeningHolds.$inferSelect

type Subject = ScreeningRequest['subject']

/**
 * Makes the checks of one subject happen one at a time. Take it first
 * in the transaction that screens, then read the subject's holds: a
 * second check waits here until the first has committed, and then
 * finds the hold the first one opened.
 *
 * The lock ends with the transaction, so it is safe behind a pooler.
 */
export async function lockScreeningSubject(
  tx: Tx,
  subject: Subject
): Promise<void> {
  const key = `screening:${JSON.stringify([subject.type, subject.id])}`
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
  )
}

/** The newest hold of a subject, or null for one that was never held. */
export async function latestHoldOf(
  db: Executor,
  subject: Subject
): Promise<ScreeningHold | null> {
  const [hold] = await db
    .select()
    .from(screeningHolds)
    .where(
      and(
        eq(screeningHolds.subjectType, subject.type),
        eq(screeningHolds.subjectId, subject.id)
      )
    )
    .orderBy(desc(screeningHolds.createdAt), desc(screeningHolds.id))
    .limit(1)
  return hold ?? null
}

/** A hold by its id, or null. */
export async function findHold(
  db: Executor,
  holdId: string
): Promise<ScreeningHold | null> {
  const [hold] = await db
    .select()
    .from(screeningHolds)
    .where(eq(screeningHolds.id, holdId))
  return hold ?? null
}

/**
 * A hold by its id, locked until the transaction ends. A write that
 * decides a hold reads it this way first, so two decisions made at the
 * same moment happen one after the other and the second sees the first.
 */
export async function lockHold(
  tx: Tx,
  holdId: string
): Promise<ScreeningHold | null> {
  const [hold] = await tx
    .select()
    .from(screeningHolds)
    .where(eq(screeningHolds.id, holdId))
    .for('update')
  return hold ?? null
}

/** The amount of a hold as the API and the logs write it. */
export function holdAmount(hold: Pick<ScreeningHold, 'asset' | 'amount'>) {
  return formatDecimal(hold.amount, ASSETS[hold.asset].scale)
}

export interface OpenHoldInput {
  /** The request that was screened. Its facts are copied onto the hold. */
  request: ScreeningRequest
  reason: HoldReason
  /** The provider's id for its check. Left out when it could not check. */
  providerReference?: string
  /** What the house rules and the provider found, for ops. Plain JSON. */
  details?: { [key: string]: Json }
  context: ScreeningContext
}

/**
 * Opens a hold for a request, and writes its first row in the
 * transitions log and an audit row, all in the caller's transaction.
 *
 * The other side of the movement is masked before it is stored. The
 * whole reference stays with the flow that owns it.
 *
 * It does not look for an earlier hold. The check behind `screen` does
 * that, under lockScreeningSubject. Should two calls still get here for
 * one subject, the second fails on the unique index and its
 * transaction rolls back.
 */
export async function openHold(
  tx: Tx,
  input: OpenHoldInput
): Promise<ScreeningHold> {
  const { request, reason, context } = input
  const { subject, counterparty } = request

  const [hold] = await tx
    .insert(screeningHolds)
    .values({
      subjectType: subject.type,
      subjectId: subject.id,
      customerId: request.customerId,
      reason,
      providerReference: input.providerReference ?? null,
      direction: request.direction,
      asset: request.asset,
      amount: request.amount,
      counterpartyKind: counterparty?.kind ?? null,
      counterpartyReference: counterparty
        ? maskCounterpartyReference(counterparty.reference)
        : null,
      // Cleaned as an audit row is: what a provider sends can carry a
      // secret, and the row is kept for good
      details: redact(input.details ?? {}) as { [key: string]: Json },
    })
    .returning()

  await recordTransition(tx, {
    aggregateType: HOLD_AGGREGATE,
    aggregateId: hold.id,
    from: null,
    to: holdMachine.initial,
    reason,
    detail: { subject: { type: subject.type, id: subject.id } },
    actor: context.actor,
    requestId: context.requestId,
  })
  await writeAudit(tx, {
    actor: context.actor,
    action: 'compliance.hold.opened',
    entity: { type: 'screening_hold', id: hold.id },
    severity: 'medium',
    // A hold follows from the check, not from a click of its own
    trigger: 'system',
    requestId: context.requestId,
    after: {
      state: hold.state,
      reason,
      subject: { type: subject.type, id: subject.id },
      customerId: hold.customerId,
      direction: hold.direction,
      asset: hold.asset,
      amount: holdAmount(hold),
      providerReference: hold.providerReference,
    },
  })
  return hold
}

/**
 * The outbox has the decision of this hold already: its one event per
 * hold is stored. The hold was decided, whatever its row says, so the
 * transaction that tried to decide it again must roll back.
 */
export class HoldAlreadyDecidedError extends Error {
  override name = 'HoldAlreadyDecidedError'

  constructor(readonly holdId: string) {
    super(`Hold ${holdId} was decided already`)
  }
}

export interface DecideHoldInput {
  /** The hold as lockHold returned it, in this transaction. */
  hold: ScreeningHold
  action: HoldAction
  /**
   * Why, from the list of the action. Null only for a release a second
   * person approves that was asked for before a release said why.
   */
  note: HoldNote | null
  /** The user id of the member of staff who decides. */
  actorId: string
  at: Date
  requestId?: string
  /** The request this carries out, when a second person approved it. */
  approved?: ApprovedRequest
}

/**
 * Decides a hold: changes its state, records the move, writes an audit
 * row at high severity and appends the event that tells the flow, all
 * in the caller's transaction. They commit together or not at all.
 *
 * The caller has locked the row, checked that its copy was fresh and
 * asked the action gate. The state machine is asked here once more, so
 * a decided hold cannot be decided again whoever calls. The outbox
 * keeps one event per hold, so an event that is there already also
 * means the hold was decided: HoldAlreadyDecidedError is thrown and
 * nothing of this call is kept.
 */
export async function decideHold(
  tx: Tx,
  input: DecideHoldInput
): Promise<ScreeningHold> {
  const { hold, action, actorId } = input
  const to = HOLD_ACTION_RESOLUTIONS[action]
  holdMachine.assertTransition(hold.state, to)
  const askedBefore = action === 'release' && input.approved !== undefined
  if (input.note === null ? !askedBefore : !isHoldNoteFor(action, input.note)) {
    throw new RangeError('A decision has a note from the list of its action')
  }

  // The columns are named one by one. The version is never among them:
  // the row bumps it by itself on every update.
  const [decided] = await tx
    .update(screeningHolds)
    .set({
      state: to,
      decidedBy: actorId,
      decidedAt: input.at,
      note: input.note,
    })
    .where(
      and(eq(screeningHolds.id, hold.id), eq(screeningHolds.state, hold.state))
    )
    .returning()
  if (!decided) {
    // The row was locked and open a moment ago, so this is a caller
    // that did not lock it
    throw new Error(`Hold ${hold.id} changed while it was being decided`)
  }

  const actor = { type: 'operator', id: actorId } as const
  await recordTransition(tx, {
    aggregateType: HOLD_AGGREGATE,
    aggregateId: hold.id,
    from: hold.state,
    to,
    reason: input.note,
    detail: { ...input.approved },
    actor,
    requestId: input.requestId,
  })
  await writeAudit(tx, {
    actor,
    action:
      action === 'release'
        ? 'compliance.hold.released'
        : 'compliance.hold.rejected',
    entity: { type: 'screening_hold', id: hold.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: { state: hold.state, version: hold.version },
    after: {
      state: decided.state,
      version: decided.version,
      note: decided.note,
      subject: { type: hold.subjectType, id: hold.subjectId },
      customerId: hold.customerId,
      asset: hold.asset,
      amount: holdAmount(hold),
      ...input.approved,
    },
  })
  // On the subject's own aggregate, so it queues behind the subject's
  // other events. The flow's handler lets the money go or sends it back.
  const { appended } = await append(
    tx,
    screeningEvent({
      subject: { type: hold.subjectType, id: hold.subjectId },
      holdId: hold.id,
      resolution: to,
    })
  )
  if (!appended) throw new HoldAlreadyDecidedError(hold.id)
  return decided
}
