import 'server-only'

import { and, asc, eq, notInArray, or, sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import { TRANSFER_STATES_UNDER_WAY } from '~domain/customers/under-way'
import { lastErrorInWords } from '~domain/outbox/last-error'
import { journeyCheckOf, type JourneyCaller } from '~server/demo/journeys'
import { demoMode } from '~server/demo/mode'
import type { ProviderKind } from '~domain/providers/kinds'
import { holdOpsCopy } from '~domain/compliance/hold-copy'
import { maskCounterpartyReference } from '~domain/compliance/holds'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { TimelineDescription } from '~domain/shared/timeline'
import { findFundingSource } from '~domain/transfers/funding-sources'
import {
  exitOptionsOf,
  parkReasonCopy,
  providerMayHaveOf,
  TRANSFER_RESOLVE_NOTE_LABELS,
  transferActionGate,
  transferReasonLabel,
  isTransferResolveNote,
} from '~domain/transfers/ops-gate'
import { TRANSFER_EVENTS } from '~domain/transfers/events'
import { opsListOrderOf, type OpsListOrder } from '~domain/transfers/ops-list'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import type { TransferState } from '~domain/transfers/states'
import {
  TRANSFER_AGGREGATE,
  type TransferKind,
} from '~domain/transfers/transfer'
import { TRAVEL_RULE_STATE_LABELS } from '~domain/travel-rule/ops-gate'
import { exitDecides } from '~domain/approvals/policy'
import { wasFrozenSince } from '~domain/customers/freeze'
import { API_ERROR_CODES } from '~lib/api/problem'
import { secondPersonFor } from '~server/approvals/alone'
import { peopleOf, recordApproval, requesterOf } from '~server/approvals/store'
import type { AuthAdapter, AuthUser } from '~server/auth/adapter'
import { businessNameOf } from '~server/customers/legal-name'
import type { Executor, Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import {
  customers,
  outboxEvents,
  screeningHolds,
  transfers,
  travelRuleRecords,
  withdrawalDestinations,
} from '~server/db/schema'
import type {
  opsTransferSchema,
  opsTransferSummarySchema,
} from '~server/http/contracts/ops-transfers'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { ApiProblem } from '~server/http/problem'
import { auditTrail } from '~server/ops/audit-trail'
import { notOwnedBy } from '~server/ops/own-records'
import { usersById } from '~server/ops/people'
import { postingsFor } from '~server/ops/postings'
import { timelineOf, type StateTransition } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import { whyNotPayable } from './clear'
import { handOverKey } from './handlers'
import type { Transfer } from './moves'
import { stuckTransfer } from './sweepers'
import { waitsUntil } from './read'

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
  /** In demo mode, the journey of the caller's browser. */
  journey?: JourneyCaller | null
}

export const OPS_TRANSFER_PAGE_SIZE = 25

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A transfer by its id, or null when there is none this user may see. */
export async function findOpsTransfer(
  db: Executor,
  transferId: string,
  viewerId: string
): Promise<Transfer | null> {
  const [row] = await db
    .select()
    .from(transfers)
    .where(
      and(
        eq(transfers.id, transferId),
        notOwnedBy(viewerId, transfers.customerId)
      )
    )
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
  customerName: string | null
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
    customerName,
    asset: transfer.asset,
    amount: amountOf(transfer),
    providerReference: transfer.providerReference,
    createdAt: transfer.createdAt.toISOString(),
    // The time it was last parked is kept after it moves on. Only the
    // time a parked one has waited is news.
    parkedAt:
      transfer.state === 'parked'
        ? (transfer.parkedAt?.toISOString() ?? null)
        : null,
    version: transfer.version,
  }
}

// The list

/** The order is the list a cursor belongs to. See src/server/http/cursor.ts. */
const listName = (order: OpsListOrder) => `ops-transfers:${order}`

/** The cursor, or null for one this server did not write for a list in this order. */
export function decodeOpsTransferCursor(text: string, order: OpsListOrder) {
  return decodeCursor(text, listName(order))
}

export interface OpsTransferFilters {
  state?: TransferState
  /** Only what is over, however it ended (TRANSFER_STATES_UNDER_WAY). */
  hasEnded?: boolean
  /** Only those that wait for a person (stuckTransfer). */
  isStuck?: boolean
  kind?: TransferKind
  customerId?: string
  /** An exact transfer id, or a provider's reference. */
  search?: string
}

export interface OpsTransferPage {
  transfers: Transfer[]
  nextCursor: string | null
}

/**
 * One page of the transfers this user may see, narrowed by the
 * filters (opsListOrderOf):
 *
 * - The parked queue comes by when each was last parked, the one that
 *   has waited longest first. A late return parked today waits behind
 *   a payout parked yesterday, however old the deposit is.
 * - Every other list comes by when each was made, newest first.
 *
 * Ties go by id. Transfers of the user's own customer account are left
 * out. The cursor is the time and id of the last transfer of the page,
 * and the next page starts after it. Times are kept to the millisecond,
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
  const order = opsListOrderOf(filters.state)
  const t = transfers
  const parkedFirst = order === 'parked_first'
  // Every row of the parked queue has a park time (transfers_parked_at_check)
  const sortAt = parkedFirst ? t.parkedAt : t.createdAt

  const conditions: SQL[] = [notOwnedBy(input.viewerId, transfers.customerId)]
  if (filters.state) conditions.push(eq(t.state, filters.state))
  if (filters.hasEnded) {
    conditions.push(notInArray(t.state, [...TRANSFER_STATES_UNDER_WAY]))
  }
  if (filters.isStuck) conditions.push(stuckTransfer())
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
      parkedFirst
        ? sql`(${sortAt}, ${t.id}) > ${after}`
        : sql`(${sortAt}, ${t.id}) < ${after}`
    )
  }

  const rows = await db
    .select()
    .from(t)
    .where(and(...conditions))
    .orderBy(
      ...(parkedFirst ? [asc(sortAt), asc(t.id)] : newestFirst(sortAt, t.id))
    )
    // One more than asked for, to learn whether there is a next page
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const lastAt = last && (parkedFirst ? last.parkedAt : last.createdAt)
  return {
    transfers: page,
    nextCursor:
      rows.length > limit && last && lastAt
        ? encodeCursor({ at: lastAt, id: last.id }, listName(order))
        : null,
  }
}

// One transfer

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

/** Where the Travel Rule record of a send stands, when it has one. */
async function travelRuleOf(
  db: Executor,
  transferId: string
): Promise<OpsTransferBody['travelRule']> {
  const [record] = await db
    .select({ state: travelRuleRecords.state })
    .from(travelRuleRecords)
    .where(eq(travelRuleRecords.transferId, transferId))
  return record
    ? {
        state: record.state,
        stateLabel: TRAVEL_RULE_STATE_LABELS[record.state],
      }
    : null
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
 * Whether the provider may have the transfer, as its latest park says
 * (`providerMayHave`), or null when the park did not say. The resolve
 * request asks it as the detail page does, under the transfer's lock.
 */
export async function parkProviderMayHave(
  tx: Tx,
  transfer: Transfer
): Promise<boolean | null> {
  if (transfer.state !== 'parked') return null
  const moves = await timelineOf(tx, TRANSFER_AGGREGATE, transfer.id)
  return parkOf(transfer, moves)?.providerMayHave ?? null
}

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
    at: transfer.parkedAt?.toISOString() ?? null,
    // What the park recorded, or what its facts show (providerMayHaveOf)
    providerMayHave: providerMayHaveOf(
      transfer,
      typeof detail.providerMayHave === 'boolean'
        ? detail.providerMayHave
        : null
    ),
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
    case 'exchanging':
      return 'Waiting for the Travel Rule record'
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
        ? peopleOf(move, (id) => names.get(id)?.name ?? null)
        : null
    const words = [
      reason && `${reason}.`,
      note && note !== reason && `${note}.`,
      person,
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

/**
 * The provider an event's handler calls, so its last error can name
 * it: a deposit's hand-over and every payout and check go to the bank
 * or the custodian, and a new withdrawal goes to screening first.
 */
function providerOfEvent(
  transfer: Transfer,
  type: string
): ProviderKind | undefined {
  const moves: ProviderKind = transfer.rail === 'bank' ? 'rails' : 'custody'
  switch (type) {
    case TRANSFER_EVENTS.created:
      return transfer.kind === 'deposit' ? moves : 'screening'
    case TRANSFER_EVENTS.travel_rule_due:
      return 'travelRule'
    case TRANSFER_EVENTS.cleared:
    case TRANSFER_EVENTS.status_due:
      return moves
    default:
      return undefined
  }
}

/** The outbox events of a transfer, in the order they were appended. */
async function eventsOf(
  db: Executor,
  transfer: Transfer
): Promise<NonNullable<OpsTransferBody['events']>> {
  const rows = await db
    .select({
      id: outboxEvents.id,
      eventId: outboxEvents.eventId,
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
        eq(outboxEvents.aggregateId, transfer.id)
      )
    )
    .orderBy(asc(outboxEvents.id))
  return rows.map((row) => ({
    id: row.id.toString(),
    eventId: row.eventId,
    type: row.type,
    status: row.status,
    attempts: row.attempts,
    // Never what a provider said, and never a stack
    lastError: lastErrorInWords(row.lastError, {
      provider: providerOfEvent(transfer, row.type),
      withhold: demoMode(),
    }),
    createdAt: row.createdAt.toISOString(),
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    processedAt: row.processedAt?.toISOString() ?? null,
  }))
}

/**
 * For a parked withdrawal that can go back to `submitting`: whether
 * its customer can be paid right now, by the same check the payout
 * handler makes before it calls the provider. If not, a payout sent
 * back is parked again and nothing goes out. And whether the account was
 * frozen since they asked: then sending it back is a decision about it.
 */
async function payoutOf(
  tx: Tx,
  transfer: Transfer,
  customer: { freezes: number }
): Promise<OpsTransferBody['payout']> {
  const resumesPayout = exitOptionsOf(transfer).some(
    (exit) => exit.to === 'submitting'
  )
  if (transfer.kind !== 'withdrawal' || !resumesPayout) return null
  const because = await whyNotPayable(tx, transfer.customerId)
  return {
    payable: because === null,
    because,
    frozenSince: wasFrozenSince(transfer, customer),
  }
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
  const names = await usersById(tx, auth, [
    customer.userId,
    ...moves.flatMap((move) =>
      move.actorType === 'operator' || move.actorType === 'user'
        ? [move.actorId, requesterOf(move)]
        : []
    ),
  ])
  const user = names.get(customer.userId) ?? null
  const businessName = await businessNameOf(tx, customer)
  const park = parkOf(transfer, moves)
  const second =
    transfer.state === 'parked'
      ? await secondPersonFor(tx, {
          actorId: viewer.id,
          record: transfer,
          transferId: transfer.id,
          journey: viewer.journey,
        })
      : null

  return {
    ...opsTransferSummaryOf(transfer, businessName ?? user?.name ?? null),
    providerKey: handOverKey(transfer),
    attempt: transfer.attempt,
    resumes: transfer.resumes,
    nextAttemptAt: transfer.nextAttemptAt?.toISOString() ?? null,
    waitsUntil: (await waitsUntil(tx, transfer))?.toISOString() ?? null,
    completedAt: transfer.completedAt?.toISOString() ?? null,
    settledAt: transfer.settledAt?.toISOString() ?? null,
    counterparty: await counterpartyOf(tx, transfer),
    customer: {
      id: customer.id,
      userId: customer.userId,
      name: user?.name ?? null,
      email: user?.email ?? null,
      businessName,
      status: customer.status,
      verified: customer.verifiedAt !== null,
    },
    park,
    holdId: transfer.holdId,
    hold: can('ops:holds:read') ? await holdOf(tx, transfer) : null,
    travelRule: can('ops:travel-rule:read')
      ? await travelRuleOf(tx, transfer.id)
      : null,
    payout: await payoutOf(tx, transfer, customer),
    timeline: opsTimeline(transfer, moves, names),
    // The journals of a transfer carry its id as their reference, its
    // reverts among them
    postings: can('ops:ledger:read')
      ? await postingsFor(tx, [transfer.id])
      : null,
    // Null for a role that does not read the audit log, such as a reviewer
    auditTrail: await auditTrail(tx, {
      targetType: 'transfer',
      targetId: transfer.id,
      permissions: viewer.permissions,
      auth,
    }),
    events: can('ops:outbox:read') ? await eventsOf(tx, transfer) : null,
    exits: exitOptionsOf(transfer).map((exit) => ({
      ...exit,
      secondPerson:
        second !== null &&
        second.needed &&
        exitDecides(
          {
            ...transfer,
            // It has ways out, so it was parked from a state
            parkedFrom: transfer.parkedFrom!,
            frozenSince: wasFrozenSince(transfer, customer),
          },
          exit.to
        ),
    })),
    approval: await recordApproval(tx, {
      action: 'transfer.resolve',
      subjectId: transfer.id,
      second,
      auth,
    }),
    actions: transferActionGate({
      transfer,
      providerMayHave: park?.providerMayHave ?? null,
      permissions: viewer.permissions,
      actorId: viewer.id,
      customerUserId: customer.userId,
      journey: await journeyCheckOf(tx, viewer.journey, {
        type: 'transfer',
        id: transfer.id,
      }),
    }),
  }
}
