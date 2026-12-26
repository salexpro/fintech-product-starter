import 'server-only'

import { and, eq, gt, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core'

import type { AuditAction } from '~domain/audit/types'
import {
  APPROVAL_AGGREGATE,
  approvalExpiry,
  approvalMachine,
  APPROVAL_ERROR_CODES,
  APPROVAL_SUBJECTS,
  type ApprovalAction,
  type ApprovalAsk,
  type ApprovalLapseReason,
  type ApprovalState,
} from '~domain/approvals/request'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { Json } from '~domain/shared/json'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import { hasSignedInSince } from '~server/auth/better-auth/user-lock'
import type { Executor, Tx } from '~server/db/client'
import {
  approvalRequests,
  customerLevels,
  accountRecoveries,
  customers,
  screeningHolds,
  transfers,
  travelRuleRecords,
  userRoles,
} from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { getRouteRuntime } from '~server/http/runtime'
import { usersById } from '~server/ops/people'
import {
  recordTransition,
  type StateTransition,
} from '~server/transitions/record'

/**
 * The rows of approval requests: filing one, closing one and finding the
 * one that waits for a record. Every move writes a transition and an
 * audit row in the caller's transaction.
 *
 * Lock order, everywhere: the record first, then its customer, then its
 * request (docs/ledger.md#the-order-of-locks). The sweeper takes only the
 * request, and skips a locked one.
 */
export type ApprovalRow = typeof approvalRequests.$inferSelect

/** The action and its payload, which one column each stores apart. */
export const askOf = (row: ApprovalRow) =>
  ({ action: row.action, payload: row.payload }) as unknown as ApprovalAsk

export function approvalAmount(row: ApprovalRow): string | null {
  return row.asset === null || row.amount === null
    ? null
    : formatDecimal(row.amount, getAsset(row.asset).scale)
}

export async function lockApproval(
  tx: Tx,
  id: string
): Promise<ApprovalRow | null> {
  const [row] = await tx
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, id))
    .for('update')
  return row ?? null
}

/** What a request is about, as it was when it was filed. */
export interface ApprovalSubject {
  id: string
  /** Null for a role: the roles before are in the payload. */
  version: number | null
  aboutUserId: string
  money: { customerId: string; asset: string; amount: bigint } | null
  /** For what has no amount and is about a customer: a level, an account. */
  customerId?: string
}

const facts = (row: ApprovalRow) => ({
  request: row.action,
  subject: { type: row.subjectType, id: row.subjectId },
  customerId: row.customerId,
  asset: row.asset,
  amount: approvalAmount(row),
  requestedBy: row.requestedBy,
  payload: row.payload,
})

const AUDIT_ACTIONS = {
  approved: 'approvals.request.approved',
  declined: 'approvals.request.declined',
  withdrawn: 'approvals.request.withdrawn',
  lapsed: 'approvals.request.lapsed',
} as const satisfies Record<Exclude<ApprovalState, 'pending'>, AuditAction>

/** Ends a pending request the caller has locked. */
export async function closeApproval(
  tx: Tx,
  row: ApprovalRow,
  end: {
    to: Exclude<ApprovalState, 'pending'>
    /** Who ended it. Null when it lapsed. */
    by: string | null
    lapseReason?: ApprovalLapseReason
    now: Date
    requestId?: string
  }
): Promise<ApprovalRow> {
  approvalMachine.assertTransition(row.state, end.to)
  const [closed] = await tx
    .update(approvalRequests)
    .set({
      state: end.to,
      closedBy: end.by,
      closedAt: end.now,
      lapseReason: end.lapseReason ?? null,
    })
    .where(eq(approvalRequests.id, row.id))
    .returning()
  const actor =
    end.by === null
      ? ({ type: 'system' } as const)
      : ({ type: 'operator', id: end.by } as const)
  await recordTransition(tx, {
    aggregateType: APPROVAL_AGGREGATE,
    aggregateId: row.id,
    from: row.state,
    to: end.to,
    reason: end.lapseReason ?? null,
    actor,
    requestId: end.requestId,
  })
  await writeAudit(tx, {
    actor,
    action: AUDIT_ACTIONS[end.to],
    entity: { type: 'approval_request', id: row.id },
    severity: end.by === null ? 'info' : 'high',
    trigger: end.by === null ? 'system' : 'api',
    requestId: end.requestId,
    before: { state: row.state },
    after: { state: end.to, reason: end.lapseReason ?? null, ...facts(row) },
  })
  return closed
}

/**
 * The condition "the record is still what the request was made for": its
 * version is the one the person looked at, or the person still has the
 * roles the change started from. For a query on approval_requests.
 *
 * Somebody who has got back in by themselves since needs nothing taken away:
 * it would be the app that they came in with, or their new one. And a freeze
 * changes the customer and not the transfer. A payout may go on only by two
 * people who both decided after it, so a request from before it is out of
 * date.
 *
 * `sessionsBefore` leaves out the sessions of the last moment
 * (hasSignedInSince).
 */
export const subjectUnchanged = (sessionsBefore?: Date): SQL<boolean> => {
  const t = approvalRequests
  const versionIn = (table: PgTable, id: AnyPgColumn, version: AnyPgColumn) =>
    sql`${t.subjectVersion} = (select ${version} from ${table} where ${id} = ${t.subjectId}::uuid)`
  const noFreezeSince = sql`coalesce((${t.payload} #>> '{freezes,after}')::int = (
    select ${customers.freezes} from ${customers} where ${customers.id} = ${t.customerId}), true)`
  return sql<boolean>`coalesce(case ${t.action}
    when 'hold.release' then ${versionIn(screeningHolds, screeningHolds.id, screeningHolds.version)}
    when 'transfer.resolve' then ${versionIn(transfers, transfers.id, transfers.version)} and ${noFreezeSince}
    when 'travel_rule.approve' then ${versionIn(travelRuleRecords, travelRuleRecords.transferId, travelRuleRecords.version)}
    when 'level.raise' then ${t.subjectVersion} = coalesce(
      (select ${customerLevels.version} from ${customerLevels} where ${customerLevels.customerId} = ${t.subjectId}::uuid), 0)
    when 'customer.unfreeze' then ${versionIn(customers, customers.id, customers.version)}
    when 'second_factor.remove' then ${versionIn(customers, customers.id, customers.version)}
      and not exists (select from ${accountRecoveries}
        where ${accountRecoveries.userId} = ${t.aboutUserId} and ${accountRecoveries.at} >= ${t.requestedAt})
      and not ${hasSignedInSince(t.aboutUserId, t.requestedAt, sessionsBefore)}
    when 'role.grant' then
      array(select ${userRoles.role} from ${userRoles} where ${userRoles.userId} = ${t.subjectId} order by 1)
      = array(select jsonb_array_elements_text(${t.payload} -> 'before') order by 1)
  end, false)`
}

export async function isSubjectUnchanged(
  db: Executor,
  id: string
): Promise<boolean> {
  const [row] = await db
    .select({ unchanged: subjectUnchanged() })
    .from(approvalRequests)
    .where(eq(approvalRequests.id, id))
  return row?.unchanged ?? false
}

/** Why a request can no longer be approved, or null when it can. */
export async function lapseReasonOf(
  db: Executor,
  row: ApprovalRow,
  now: Date
): Promise<ApprovalLapseReason | null> {
  if (row.expiresAt.getTime() <= now.getTime()) return 'EXPIRED'
  return (await isSubjectUnchanged(db, row.id)) ? null : 'SUBJECT_CHANGED'
}

/**
 * Ends the request that waits for a change of this user's roles, once
 * the roles have changed another way. The caller holds the lock of role
 * changes. `except` is the request being carried out.
 */
export async function endOutdatedRoleRequest(
  tx: Tx,
  input: { userId: string; except?: string; now: Date; requestId?: string }
): Promise<void> {
  const [row] = await tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.action, 'role.grant'),
        eq(approvalRequests.subjectId, input.userId),
        eq(approvalRequests.state, 'pending')
      )
    )
    .for('update')
  if (!row || row.id === input.except) return
  await closeApproval(tx, row, {
    to: 'lapsed',
    by: null,
    lapseReason: 'SUBJECT_CHANGED',
    now: input.now,
    requestId: input.requestId,
  })
}

/**
 * Files a request, and changes nothing else. The caller holds the lock
 * of the record, has run every check of the action for the person who
 * asks, and answers 202.
 *
 * A request for the same action on the same record is in the way: 409
 * APPROVAL_PENDING. One that ran out of time, or was made for an older
 * state of the record, is closed here first.
 */
export async function fileApproval(
  tx: Tx,
  input: {
    ask: ApprovalAsk
    subject: ApprovalSubject
    requestedBy: string
    now: Date
    requestId?: string
  }
): Promise<ApprovalRow> {
  const { ask, subject, now, requestId } = input
  const [before] = await tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.action, ask.action),
        eq(approvalRequests.subjectId, subject.id),
        eq(approvalRequests.state, 'pending')
      )
    )
    .for('update')
  if (before) {
    const lapseReason = await lapseReasonOf(tx, before, now)
    if (!lapseReason) {
      throw new ApiProblem({
        status: 409,
        code: APPROVAL_ERROR_CODES.pending,
        detail:
          'Someone asked for this already, and the request waits for a second person.',
      })
    }
    await closeApproval(tx, before, {
      to: 'lapsed',
      by: null,
      lapseReason,
      now,
      requestId,
    })
  }

  const [row] = await tx
    .insert(approvalRequests)
    .values({
      action: ask.action,
      subjectType: APPROVAL_SUBJECTS[ask.action],
      subjectId: subject.id,
      subjectVersion: subject.version,
      payload: ask.payload as unknown as { [key: string]: Json },
      aboutUserId: subject.aboutUserId,
      customerId: subject.money?.customerId ?? subject.customerId,
      asset: subject.money?.asset,
      amount: subject.money?.amount,
      requestedBy: input.requestedBy,
      requestedAt: now,
      expiresAt: approvalExpiry(now),
    })
    .returning()
  const actor = { type: 'operator', id: input.requestedBy } as const
  await recordTransition(tx, {
    aggregateType: APPROVAL_AGGREGATE,
    aggregateId: row.id,
    from: null,
    to: row.state,
    actor,
    requestId,
  })
  await writeAudit(tx, {
    actor,
    action: 'approvals.request.filed',
    entity: { type: 'approval_request', id: row.id },
    severity: 'high',
    trigger: 'api',
    requestId,
    after: { state: row.state, ...facts(row) },
  })
  return row
}

/** What the page of a record says of a second person. */
export interface RecordApproval {
  needed: boolean
  because: string | null
  pending: {
    id: string
    requestedBy: { id: string; name: string | null }
    expiresAt: string
  } | null
}

/**
 * For the page of a record: whether its action needs a second person
 * now, and the request that waits, if one does. A request that can no
 * longer be approved does not count as waiting.
 */
export async function recordApproval(
  db: Executor,
  input: {
    /** One record can have more than one: a level and a frozen account. */
    action: ApprovalAction
    subjectId: string
    /** From secondPersonFor. Null once nothing is left to decide. */
    second: { needed: boolean; because: string | null } | null
    auth: AuthAdapter
  }
): Promise<RecordApproval> {
  const { needed, because } = input.second ?? { needed: false, because: null }
  const [row] = await db
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.action, input.action),
        eq(approvalRequests.subjectId, input.subjectId),
        eq(approvalRequests.state, 'pending'),
        gt(approvalRequests.expiresAt, getRouteRuntime().now()),
        subjectUnchanged()
      )
    )
  if (!row) return { needed, because, pending: null }
  const users = await usersById(db, input.auth, [row.requestedBy])
  return {
    needed,
    because,
    pending: {
      id: row.id,
      requestedBy: {
        id: row.requestedBy,
        name: users.get(row.requestedBy)?.name ?? null,
      },
      expiresAt: row.expiresAt.toISOString(),
    },
  }
}

type Move = Pick<StateTransition, 'actorId' | 'detail'>

/** Who asked for a move that a second person approved, or null. */
export function requesterOf(move: Pick<Move, 'detail'>): string | null {
  const { requestedBy } = (move.detail ?? {}) as { requestedBy?: unknown }
  return typeof requestedBy === 'string' ? requestedBy : null
}

/** The people of a move, in words for ops: one, or the two of an approval. */
export function peopleOf(
  move: Move,
  nameOf: (id: string) => string | null
): string | undefined {
  if (!move.actorId) return undefined
  const words = (id: string) => nameOf(id) ?? id
  const requester = requesterOf(move)
  return requester
    ? `Asked for by ${words(requester)}, approved by ${words(move.actorId)}.`
    : `By ${words(move.actorId)}.`
}
