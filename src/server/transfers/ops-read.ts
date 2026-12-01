import 'server-only'

import { and, asc, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import { holdOpsCopy } from '~domain/compliance/hold-copy'
import { maskCounterpartyReference } from '~domain/compliance/holds'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { TimelineDescription } from '~domain/shared/timeline'
import { findFundingSource } from '~domain/transfers/funding-sources'
import {
  exitOptionsOf,
  parkReasonCopy,
  TRANSFER_RESOLVE_NOTE_LABELS,
  transferActionGate,
  transferReasonLabel,
  isTransferResolveNote,
} from '~domain/transfers/ops-gate'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import type { TransferState } from '~domain/transfers/states'
import {
  TRANSFER_AGGREGATE,
  type TransferKind,
} from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter, AuthUser } from '~server/auth/adapter'
import type { Executor, Tx } from '~server/db/client'
import {
  customers,
  outboxEvents,
  screeningHolds,
  stateTransitions,
  transfers,
  withdrawalDestinations,
} from '~server/db/schema'
import type {
  opsTransferSchema,
  opsTransferSummarySchema,
} from '~server/http/contracts/ops-transfers'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { ApiProblem } from '~server/http/problem'
import { auditTrail } from '~server/ops/audit-trail'
import { postingsFor } from '~server/ops/postings'
import { timelineOf, type StateTransition } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import { handOverKey, whyNotPayable } from './handlers'
import type { Transfer } from './moves'

/**
 * What the ops console reads of transfers, for the routes under
 * /api/ops/v1/transfers: the list and its paging, and everything the
 * detail screen shows. Nothing here changes a row. Resolving a parked
 * transfer is in ops-resolve.ts.
 *
 * A transfer of the person's own customer account is never shown to
 * them here, in the list or by its id. Its story holds why it was
 * parked, the hold that stopped it and who on staff acted, and a
 * customer is told none of that.
 */

export type OpsTransferSummaryBody = z.input<typeof opsTransferSummarySchema>
export type OpsTransferBody = z.input<typeof opsTransferSchema>

/** The person asking, as the gate and the read need them. */
export interface OpsTransferViewer {
  id: string
  permissions: readonly Permission[]
}

export const OPS_TRANSFER_PAGE_SIZE = 25

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** True for a transfer of someone other than this user. */
const aboutSomeoneElse = (viewerId: string) =>
  sql`NOT EXISTS (
    SELECT 1 FROM ${customers}
     WHERE ${customers.id} = ${transfers.customerId}
       AND ${customers.userId} = ${viewerId})`

/** A transfer by its id, or null when there is none this user may see. */
export async function findOpsTransfer(
  db: Executor,
  transferId: string,
  viewerId: string
): Promise<Transfer | null> {
  const [row] = await db
    .select()
    .from(transfers)
    .where(and(eq(transfers.id, transferId), aboutSomeoneElse(viewerId)))
  return row ?? null
}

/** A transfer, or 404. */
export function opsTransferOr404<T>(transfer: T | null): T {
  if (!transfer) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no transfer with this id.',
    })
  }
  return transfer
}

const amountOf = (transfer: Transfer) =>
  formatDecimal(transfer.amount, getAsset(transfer.asset).scale)

/** The reason of a transfer in a few words, for a list. */
function reasonLabelOf(transfer: Transfer): string | null {
  if (transfer.state === 'parked') {
    return parkReasonCopy(transfer.failureReason).label
  }
  return transferReasonLabel(transfer.failureReason)
}

export function opsTransferSummaryOf(
  transfer: Transfer,
  parkedAt: Date | null
): OpsTransferSummaryBody {
  return {
    id: transfer.id,
    kind: transfer.kind,
    rail: transfer.rail,
    state: transfer.state,
    parkedFrom: transfer.parkedFrom,
    reason: transfer.failureReason,
    reasonLabel: reasonLabelOf(transfer),
    customerId: transfer.customerId,
    asset: transfer.asset,
    amount: amountOf(transfer),
    providerReference: transfer.providerReference,
    createdAt: transfer.createdAt.toISOString(),
    parkedAt:
      transfer.state === 'parked' ? (parkedAt?.toISOString() ?? null) : null,
    version: transfer.version,
  }
}

// The list

/**
 * The order of a list. Parked transfers wait for a person, so the one
 * that has waited longest comes first. Every other list is a record of
 * what happened, newest first.
 */
export type OpsTransferOrder = 'oldest' | 'newest'

export const orderOfList = (state: TransferState | undefined) =>
  state === 'parked' ? 'oldest' : 'newest'

/** The order is the list a cursor belongs to. See src/server/http/cursor.ts. */
const listName = (order: OpsTransferOrder) => `ops-transfers:${order}`

/** The cursor, or null for one this server did not write for a list in this order. */
export function decodeOpsTransferCursor(text: string, order: OpsTransferOrder) {
  return decodeCursor(text, listName(order))
}

export interface OpsTransferFilters {
  state?: TransferState
  kind?: TransferKind
  customerId?: string
  /** An exact transfer id, or a provider's reference. */
  search?: string
}

export interface OpsTransferPage {
  transfers: Transfer[]
  /** When each parked transfer of the page was parked, by id. */
  parkedAt: Map<string, Date>
  nextCursor: string | null
}

/**
 * One page of the transfers this user may see, narrowed by the
 * filters. Parked transfers come oldest first, every other list newest
 * first, by the time each was created and then its id. Transfers of
 * the user's own customer account are left out.
 *
 * The cursor is the time and id of the last transfer of the page, and
 * the next page starts after it. Rows are written to the millisecond,
 * so the time in the cursor names a row exactly.
 */
export async function listOpsTransfers(
  db: Executor,
  input: {
    filters: OpsTransferFilters
    cursor: { at: Date; id: string } | null
    limit: number
    viewerId: string
  }
): Promise<OpsTransferPage> {
  const { filters, cursor, limit } = input
  const order = orderOfList(filters.state)
  const t = transfers

  const conditions: SQL[] = [aboutSomeoneElse(input.viewerId)]
  if (filters.state) conditions.push(eq(t.state, filters.state))
  if (filters.kind) conditions.push(eq(t.kind, filters.kind))
  if (filters.customerId) conditions.push(eq(t.customerId, filters.customerId))
  if (filters.search) {
    const byReference = eq(t.providerReference, filters.search)
    // Only an id can be compared with the id column: anything else is
    // not a uuid, and Postgres would refuse the query
    conditions.push(
      UUID.test(filters.search)
        ? (or(eq(t.id, filters.search.toLowerCase()), byReference) as SQL)
        : byReference
    )
  }
  if (cursor) {
    const after = sql`(${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
    conditions.push(
      order === 'oldest'
        ? sql`(${t.createdAt}, ${t.id}) > ${after}`
        : sql`(${t.createdAt}, ${t.id}) < ${after}`
    )
  }

  const rows = await db
    .select()
    .from(t)
    .where(and(...conditions))
    .orderBy(
      ...(order === 'oldest'
        ? [asc(t.createdAt), asc(t.id)]
        : [desc(t.createdAt), desc(t.id)])
    )
    // One more than asked for, to learn whether there is a next page
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    transfers: page,
    parkedAt: await parkedAtOf(db, page),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ at: last.createdAt, id: last.id }, listName(order))
        : null,
  }
}

/** When each parked transfer was parked: its latest move to `parked`. */
async function parkedAtOf(
  db: Executor,
  list: readonly Transfer[]
): Promise<Map<string, Date>> {
  const ids = list
    .filter((transfer) => transfer.state === 'parked')
    .map((transfer) => transfer.id)
  if (ids.length === 0) return new Map()
  const rows = await db
    .select({
      id: stateTransitions.aggregateId,
      at: sql<Date>`max(${stateTransitions.createdAt})`.mapWith(
        stateTransitions.createdAt
      ),
    })
    .from(stateTransitions)
    .where(
      and(
        eq(stateTransitions.aggregateType, TRANSFER_AGGREGATE),
        inArray(stateTransitions.aggregateId, ids),
        eq(stateTransitions.toState, 'parked')
      )
    )
    .groupBy(stateTransitions.aggregateId)
  return new Map(rows.map((row) => [row.id, row.at]))
}

// One transfer

/** The users with these ids, by id. One the provider no longer has is null. */
async function usersOf(
  db: Executor,
  auth: AuthAdapter,
  ids: readonly string[]
): Promise<Map<string, AuthUser | null>> {
  const unique = [...new Set(ids)]
  const users = await Promise.all(unique.map((id) => auth.users.find(db, id)))
  return new Map(unique.map((id, index) => [id, users[index]]))
}

/** The bank account or the address of a transfer, masked. */
async function counterpartyOf(
  db: Executor,
  transfer: Transfer
): Promise<OpsTransferBody['counterparty']> {
  if (transfer.rail === 'bank') {
    const source = transfer.fundingSourceId
      ? findFundingSource(transfer.fundingSourceId)
      : null
    if (!source) return null
    return {
      kind: 'bank_account',
      label: `${source.label}, ${source.bankName}`,
      reference: `****${source.accountEnding}`,
    }
  }
  if (!transfer.destinationId) return null
  const [destination] = await db
    .select({
      label: withdrawalDestinations.label,
      address: withdrawalDestinations.address,
    })
    .from(withdrawalDestinations)
    .where(eq(withdrawalDestinations.id, transfer.destinationId))
  if (!destination) return null
  return {
    kind: 'chain_address',
    label: destination.label,
    reference: maskCounterpartyReference(destination.address),
  }
}

/** The hold that stopped a withdrawal, when there is one to read. */
async function holdOf(
  db: Executor,
  transfer: Transfer
): Promise<OpsTransferBody['hold']> {
  // The id is text on the transfer. Only a uuid can name a hold.
  if (!transfer.holdId || !UUID.test(transfer.holdId)) return null
  const [hold] = await db
    .select()
    .from(screeningHolds)
    .where(eq(screeningHolds.id, transfer.holdId))
  if (!hold) return null
  return {
    id: hold.id,
    state: hold.state,
    reason: hold.reason,
    reasonLabel: holdOpsCopy(hold.reason).label,
    openedAt: hold.createdAt.toISOString(),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const numberOrNull = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) ? value : null

const shortText = (value: unknown, length = 120) =>
  typeof value === 'string' && value.trim() !== ''
    ? value.trim().slice(0, length)
    : null

/**
 * Why and when a parked transfer was parked, from its latest move to
 * `parked`. The detail of that move is read through an allow list of
 * plain facts. What a provider said, and anything else it holds, stays
 * in the log.
 */
function parkOf(
  transfer: Transfer,
  moves: readonly StateTransition[]
): OpsTransferBody['park'] {
  if (transfer.state !== 'parked' || transfer.parkedFrom === null) return null
  const move = moves.findLast((entry) => entry.toState === 'parked')
  const detail = isRecord(move?.detail) ? move.detail : {}
  const copy = parkReasonCopy(transfer.failureReason)
  const returnReason = shortText(detail.returnReason, 64)
  return {
    from: transfer.parkedFrom,
    reason: transfer.failureReason,
    label: copy.label,
    meaning: copy.meaning,
    at: move?.createdAt.toISOString() ?? null,
    providerMayHave:
      typeof detail.providerMayHave === 'boolean'
        ? detail.providerMayHave
        : null,
    attempts: numberOrNull(detail.attempts),
    checks: numberOrNull(detail.checks),
    because: shortText(detail.because),
    returnReason:
      returnReason && /^[A-Z][A-Z0-9_]*$/.test(returnReason)
        ? returnReason
        : null,
  }
}

/** The title of each state a move enters, in words for ops. */
function stepTitle(kind: TransferKind, state: string): string {
  switch (state) {
    case 'created':
      return 'Created'
    case 'held':
      return 'Held for review'
    case 'submitting':
      return 'Cleared for the payout'
    case 'submitted':
      return kind === 'deposit' ? 'Taken by the bank' : 'Taken by the provider'
    case 'pending':
      return 'On its way'
    case 'settled':
      return 'Settled'
    case 'returned':
      return 'Returned'
    case 'failed':
      return 'Failed'
    case 'rejected':
      return 'Rejected after a review'
    case 'parked':
      return 'Parked'
    default:
      return state
  }
}

const ENDED_BADLY = ['failed', 'returned', 'rejected']

/**
 * The moves of a transfer for ops: the product's own states, the
 * reason in words, the note of a person and who made the move. The
 * last move into `parked` waits for someone.
 */
function opsTimeline(
  transfer: Transfer,
  moves: readonly StateTransition[],
  names: Map<string, AuthUser | null>
) {
  const latest = moves.at(-1)
  return toTimeline(moves, (move): TimelineDescription => {
    const resumed = move.reason === TRANSFER_REASONS.resumed
    const reason =
      move.reason === null || resumed
        ? null
        : move.toState === 'parked'
          ? parkReasonCopy(move.reason).label
          : (transferReasonLabel(move.reason) ?? move.reason)
    const note =
      isRecord(move.detail) && isTransferResolveNote(move.detail.note)
        ? TRANSFER_RESOLVE_NOTE_LABELS[move.detail.note]
        : null
    const person =
      move.actorType === 'operator' || move.actorType === 'user'
        ? move.actorId
          ? (names.get(move.actorId)?.name ?? move.actorId)
          : null
        : null
    const words = [
      reason && `${reason}.`,
      note && note !== reason && `${note}.`,
      person && `By ${person}.`,
    ].filter(Boolean)
    const waiting =
      move.toState === 'parked' &&
      move.id === latest?.id &&
      transfer.state === 'parked'
    return {
      state: move.toState,
      title: resumed
        ? `Sent back to ${move.toState}`
        : stepTitle(transfer.kind, move.toState),
      ...(words.length > 0 ? { description: words.join(' ') } : {}),
      tone: waiting
        ? 'attention'
        : ENDED_BADLY.includes(move.toState)
          ? 'failed'
          : 'done',
    }
  })
}

/** The most of an error a screen shows. */
const MAX_ERROR_WORDS = 300

/**
 * An outbox error in words: its first line, without any stack frame,
 * and no longer than a screen needs. The drain writes it without a
 * stack (describeError), and this keeps it so whatever wrote it.
 */
export function errorInWords(text: string | null): string | null {
  if (text === null) return null
  const [first] = text.split(/\r?\n/)
  const words = first.replace(/\s+at\s+\S+\s+\(.*$/, '').trim()
  if (words === '') return null
  return words.length > MAX_ERROR_WORDS
    ? `${words.slice(0, MAX_ERROR_WORDS - 3)}...`
    : words
}

/** The outbox events of a transfer, in the order they were appended. */
async function eventsOf(
  db: Executor,
  transferId: string
): Promise<NonNullable<OpsTransferBody['events']>> {
  const rows = await db
    .select({
      id: outboxEvents.id,
      type: outboxEvents.type,
      status: outboxEvents.status,
      attempts: outboxEvents.attempts,
      lastError: outboxEvents.lastError,
      createdAt: outboxEvents.createdAt,
      nextAttemptAt: outboxEvents.nextAttemptAt,
      processedAt: outboxEvents.processedAt,
    })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, TRANSFER_AGGREGATE),
        eq(outboxEvents.aggregateId, transferId)
      )
    )
    .orderBy(asc(outboxEvents.id))
  return rows.map((row) => ({
    id: row.id.toString(),
    type: row.type,
    status: row.status,
    attempts: row.attempts,
    lastError: errorInWords(row.lastError),
    createdAt: row.createdAt.toISOString(),
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    processedAt: row.processedAt?.toISOString() ?? null,
  }))
}

/** The most audit rows a detail screen shows: the latest ones. */
const AUDIT_ROWS = 200

/**
 * The audit trail of a transfer, for a role that reads the audit log.
 * Null for any other role: a reviewer reads transfers, and must not
 * read who on staff did what.
 */
async function auditTrailOf(
  db: Executor,
  transfer: Transfer,
  auth: AuthAdapter,
  permissions: readonly Permission[]
): Promise<OpsTransferBody['auditTrail']> {
  if (!permissions.includes('ops:audit:read')) return null
  // One more than shown, to know whether older rows were left out
  const rows = await auditTrail(db, {
    targetType: 'transfer',
    targetId: transfer.id,
    auth,
    limit: AUDIT_ROWS + 1,
  })
  const truncated = rows.length > AUDIT_ROWS
  return { entries: truncated ? rows.slice(1) : rows, truncated }
}

/**
 * For a parked withdrawal that can go back to `submitting`: whether
 * its customer can be paid right now, by the same check the payout
 * handler makes before it calls the provider. If not, a payout sent
 * back is parked again and nothing goes out.
 */
async function payoutOf(
  tx: Tx,
  transfer: Transfer
): Promise<OpsTransferBody['payout']> {
  const resumesPayout = exitOptionsOf(transfer).some(
    (exit) => exit.to === 'submitting'
  )
  if (transfer.kind !== 'withdrawal' || !resumesPayout) return null
  const because = await whyNotPayable(tx, transfer.customerId)
  return { payable: because === null, because }
}

/**
 * Everything the detail screen shows of a transfer: the facts, the
 * customer, why it was parked, its moves, its journals, its audit rows
 * and its events, and for each way out of `parked` whether this viewer
 * may take it now.
 *
 * It reads several tables after the transfer. Pass a transaction that
 * sees one moment: readSnapshot for a read, or the transaction of a
 * resolve that holds the row's lock.
 */
export async function opsTransferView(
  tx: Tx,
  input: { transfer: Transfer; auth: AuthAdapter; viewer: OpsTransferViewer }
): Promise<OpsTransferBody> {
  const { transfer, auth, viewer } = input
  const can = (permission: Permission) =>
    viewer.permissions.includes(permission)

  const [customer] = await tx
    .select()
    .from(customers)
    .where(eq(customers.id, transfer.customerId))
  if (!customer) {
    // A foreign key keeps the customer of every transfer
    throw new Error(
      `Transfer ${transfer.id} points at a customer that is missing`
    )
  }

  const moves = await timelineOf(tx, TRANSFER_AGGREGATE, transfer.id)
  const names = await usersOf(tx, auth, [
    customer.userId,
    ...moves.flatMap((move) =>
      (move.actorType === 'operator' || move.actorType === 'user') &&
      move.actorId
        ? [move.actorId]
        : []
    ),
  ])
  const user = names.get(customer.userId) ?? null
  const park = parkOf(transfer, moves)

  return {
    ...opsTransferSummaryOf(transfer, park?.at ? new Date(park.at) : null),
    providerKey: handOverKey(transfer),
    attempt: transfer.attempt,
    resumes: transfer.resumes,
    nextAttemptAt: transfer.nextAttemptAt?.toISOString() ?? null,
    completedAt: transfer.completedAt?.toISOString() ?? null,
    settledAt: transfer.settledAt?.toISOString() ?? null,
    counterparty: await counterpartyOf(tx, transfer),
    customer: {
      id: customer.id,
      userId: customer.userId,
      name: user?.name ?? null,
      email: user?.email ?? null,
      status: customer.status,
      verified: customer.verifiedAt !== null,
    },
    park,
    holdId: transfer.holdId,
    hold: can('ops:holds:read') ? await holdOf(tx, transfer) : null,
    payout: await payoutOf(tx, transfer),
    timeline: opsTimeline(transfer, moves, names),
    // The journals of a transfer carry its id as their reference, its
    // reverts among them
    postings: can('ops:ledger:read')
      ? await postingsFor(tx, [transfer.id])
      : null,
    auditTrail: await auditTrailOf(tx, transfer, auth, viewer.permissions),
    events: can('ops:outbox:read') ? await eventsOf(tx, transfer.id) : null,
    exits: exitOptionsOf(transfer),
    actions: transferActionGate({
      transfer,
      permissions: viewer.permissions,
      actorId: viewer.id,
      customerUserId: customer.userId,
    }),
  }
}
