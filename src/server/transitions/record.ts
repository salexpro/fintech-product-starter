import 'server-only'

import { and, asc, eq } from 'drizzle-orm'

import { redact } from '~domain/audit/redact'
import type { AuditActorType } from '~domain/audit/types'
import type { Json } from '~domain/shared/json'
import { isReasonCode } from '~domain/shared/reason-code'
import type { Executor, Tx } from '~server/db/client'
import { stateTransitions } from '~server/db/schema'

/**
 * The transitions log: one row for every change of state of a record
 * that moves through a state machine.
 *
 * How it differs from the audit log. Both are append-only, and a change
 * of state often writes to both, but they answer different questions:
 *
 * - The audit log answers "who did what, and what did the record look
 *   like before and after". It is for staff and auditors, covers every
 *   kind of action (a role change, a switch, a posting) and is never
 *   shown to a customer.
 * - The transitions log answers "where is this record in its flow, and
 *   how did it get there". It holds states and reason codes only, has
 *   one row per move, and is what the customer's timeline and the ops
 *   detail view read.
 *
 * So the audit log is the evidence and this is the story. Neither
 * replaces the other: a move a person made by hand writes an audit row
 * as well.
 */
export type StateTransition = typeof stateTransitions.$inferSelect

export interface TransitionInput {
  /** The kind of record, as the outbox names it: transfer, order. */
  aggregateType: string
  aggregateId: string
  /** The state the record was in. Null for its first row. */
  from: string | null
  to: string
  /**
   * Why, as a stable code in upper snake case, such as SCREENING_HOLD.
   * The interface maps it to a sentence. Never a sentence itself.
   */
  reason?: string | null
  /** Facts about this one move. Secrets are removed before it is stored. */
  detail?: Record<string, unknown>
  /** Who or what made the move. A worker is `{ type: 'system' }`. */
  actor: { type: AuditActorType; id?: string }
  /** Ties the row to a request and its log lines. */
  requestId?: string
}

/**
 * Records one move. Call it with the transaction that changes the
 * record's state, after the state machine has allowed the move, so the
 * row exists exactly when the change does.
 *
 * It takes a transaction and not just any client on purpose: a row
 * written outside the change it describes could not be taken back.
 */
export async function recordTransition(
  tx: Tx,
  input: TransitionInput
): Promise<StateTransition> {
  if (!input.aggregateType || !input.aggregateId || !input.to) {
    throw new RangeError(
      'A transition needs an aggregate type, an aggregate id and a state'
    )
  }
  if (input.from === '') {
    throw new RangeError('The first transition has no from state: pass null')
  }
  const reason = input.reason ?? null
  if (reason !== null && !isReasonCode(reason)) {
    throw new RangeError(
      'A reason is a code in upper snake case, such as SCREENING_HOLD'
    )
  }

  const [row] = await tx
    .insert(stateTransitions)
    .values({
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      fromState: input.from,
      toState: input.to,
      reason,
      // The same cleaning as audit rows: no secrets, and bigint and Date
      // become strings that JSON can hold
      detail: redact(input.detail ?? {}) as { [key: string]: Json },
      actorType: input.actor.type,
      actorId: input.actor.id ?? null,
      requestId: input.requestId ?? null,
    })
    .returning()
  return row
}

/** Every move of one record, oldest first. Empty for an unknown record. */
export function timelineOf(
  db: Executor,
  aggregateType: string,
  aggregateId: string
): Promise<StateTransition[]> {
  return db
    .select()
    .from(stateTransitions)
    .where(
      and(
        eq(stateTransitions.aggregateType, aggregateType),
        eq(stateTransitions.aggregateId, aggregateId)
      )
    )
    .orderBy(asc(stateTransitions.id))
}
