import 'server-only'

import { and, asc, count, eq, min, sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'

import type { ApprovedRequest } from '~domain/approvals/request'
import type { Permission } from '~domain/authz/permissions'
import { maskCounterpartyReference } from '~domain/compliance/holds'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { TimelineDescription } from '~domain/shared/timeline'
import { travelRuleDueEvent } from '~domain/transfers/events'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import {
  approveNotesFor,
  TRAVEL_RULE_DECIDE_PERMISSION,
  TRAVEL_RULE_DECLINE_LABELS,
  TRAVEL_RULE_ERROR_CODES,
  TRAVEL_RULE_METHOD_LABELS,
  TRAVEL_RULE_NOTE_LABELS,
  TRAVEL_RULE_REVIEW_COPY,
  travelRuleActionGate,
  type TravelRuleAction,
  type TravelRuleActionAnswer,
  type TravelRuleApproveNote,
  type TravelRuleRejectNote,
} from '~domain/travel-rule/ops-gate'
import {
  TRAVEL_RULE_AGGREGATE,
  type TravelRuleDeclineReason,
  type TravelRuleReviewReason,
} from '~domain/travel-rule/record'
import { API_ERROR_CODES } from '~lib/api/problem'
import { secondPersonFor, secondPersonForAction } from '~server/approvals/alone'
import {
  fileApproval,
  peopleOf,
  recordApproval,
  requesterOf,
} from '~server/approvals/store'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import { holdStanding } from '~server/customers/standing'
import type { Executor, Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import {
  customers,
  transfers,
  travelRuleParties,
  travelRuleRecords,
  withdrawalDestinations,
} from '~server/db/schema'
import {
  journeyCheckOf,
  otherTourProblem,
  type JourneyCaller,
} from '~server/demo/journeys'
import type {
  listTravelRuleContract,
  TravelRuleListFilter,
  travelRuleSchema,
} from '~server/http/contracts/ops-travel-rule'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { post } from '~server/ledger/post'
import { auditTrail } from '~server/ops/audit-trail'
import { notOwnedBy } from '~server/ops/own-records'
import { usersById } from '~server/ops/people'
import { append } from '~server/outbox/append'
import { providerKey } from '~server/providers/key'
import { clearForPayout } from '~server/transfers/clear'
import {
  aboutOf,
  failTransfer,
  lockTransfer,
  type Transfer,
} from '~server/transfers/moves'
import { timelineOf, type StateTransition } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import { answerTimes } from './handler'
import {
  lockRecord,
  moveRecord,
  partiesOf,
  type TravelRuleRecord,
} from './store'

/**
 * What the ops console reads and does with Travel Rule records, for the
 * routes under /api/ops/v1/travel-rule. The rules of an action are in
 * the gate (src/domain/travel-rule/ops-gate.ts).
 */

export type TravelRuleBody = z.input<typeof travelRuleSchema>
type ListedBody = z.input<
  (typeof listTravelRuleContract)['responses'][200]['body']
>['records'][number]
type SummaryBody = Omit<ListedBody, 'customerName'>

/** The person asking, as the gate needs them. */
export interface TravelRuleViewer {
  id: string
  permissions: readonly Permission[]
  /** In demo mode, the journey of the caller's browser. */
  journey?: JourneyCaller | null
}

const PAGE_SIZE = 25

const acusd = (units: bigint) => formatDecimal(units, ASSETS.ACUSD.scale)

const notFound = () =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: 'There is no Travel Rule record with this id.',
  })

function summaryOf(record: TravelRuleRecord, transfer: Transfer): SummaryBody {
  return {
    transferId: record.transferId,
    state: record.state,
    customerId: record.customerId,
    asset: transfer.asset,
    amount: acusd(transfer.amount),
    heldBy: record.heldBy,
    providerName: record.providerName,
    recipient: record.recipient,
    reviewReason: record.reviewReason,
    reviewLabel:
      record.reviewReason && TRAVEL_RULE_REVIEW_COPY[record.reviewReason].label,
    reviewAt: record.reviewAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    version: record.version,
  }
}

// The list

const listName = (filter: TravelRuleListFilter) => `travel-rule:${filter}`

/**
 * One page of the records this user may see. The queue comes by how
 * long each has waited, and every other list newest first. Records of
 * the user's own customer account are left out.
 */
export async function listTravelRule(
  db: Executor,
  input: {
    filter?: TravelRuleListFilter
    cursor?: string
    limit?: number
    viewerId: string
    /** Whether the user may decide records, and so read names. */
    mayDecide: boolean
  }
): Promise<{ records: ListedBody[]; nextCursor: string | null }> {
  const { filter = 'in_review', limit = PAGE_SIZE } = input
  const t = travelRuleRecords
  const queue = filter === 'in_review'
  const sortAt = queue ? t.reviewAt : t.createdAt

  const conditions: SQL[] = [notOwnedBy(input.viewerId, t.customerId)]
  if (filter !== 'all') conditions.push(eq(t.state, filter))
  if (input.cursor !== undefined) {
    const cursor = decodeCursor(input.cursor, listName(filter))
    if (!cursor) {
      throw new ApiProblem({
        status: 422,
        code: API_ERROR_CODES.validation_failed,
        detail: 'The request is not valid.',
        errors: [
          {
            path: 'cursor',
            message:
              'Not a cursor of this list. Start again from the first page.',
          },
        ],
      })
    }
    const after = sql`(${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
    conditions.push(
      queue
        ? sql`(${sortAt}, ${t.transferId}) > ${after}`
        : sql`(${sortAt}, ${t.transferId}) < ${after}`
    )
  }

  const rows = await db
    .select({
      record: t,
      transfer: transfers,
      name: input.mayDecide
        ? travelRuleParties.originatorName
        : sql<null>`null`,
    })
    .from(t)
    .innerJoin(transfers, eq(transfers.id, t.transferId))
    .leftJoin(travelRuleParties, eq(travelRuleParties.transferId, t.transferId))
    .where(and(...conditions))
    .orderBy(
      ...(queue
        ? [asc(sortAt), asc(t.transferId)]
        : newestFirst(sortAt, t.transferId))
    )
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page.at(-1)?.record
  const lastAt = last && (queue ? last.reviewAt : last.createdAt)
  return {
    records: page.map(({ record, transfer, name }) => ({
      ...summaryOf(record, transfer),
      customerName: name,
    })),
    nextCursor:
      rows.length > limit && last && lastAt
        ? encodeCursor({ at: lastAt, id: last.transferId }, listName(filter))
        : null,
  }
}

/** How many records wait for a person, as the list counts them. */
export async function countTravelRuleReviews(
  db: Executor,
  viewerId: string
): Promise<{ waiting: number; oldestAt: Date | null }> {
  const [row] = await db
    .select({ waiting: count(), oldestAt: min(travelRuleRecords.reviewAt) })
    .from(travelRuleRecords)
    .where(
      and(
        eq(travelRuleRecords.state, 'in_review'),
        notOwnedBy(viewerId, travelRuleRecords.customerId)
      )
    )
  return { waiting: row.waiting, oldestAt: row.oldestAt ?? null }
}

// One record

/** A record with its send, or 404, also for one of the person's own. */
export async function findTravelRule(
  db: Executor,
  transferId: string,
  viewerId: string
): Promise<{ record: TravelRuleRecord; transfer: Transfer }> {
  const [found] = await db
    .select({ record: travelRuleRecords, transfer: transfers })
    .from(travelRuleRecords)
    .innerJoin(transfers, eq(transfers.id, travelRuleRecords.transferId))
    .where(
      and(
        eq(travelRuleRecords.transferId, transferId),
        notOwnedBy(viewerId, travelRuleRecords.customerId)
      )
    )
  if (!found) throw notFound()
  return found
}

/** One move of a record, in words for ops. */
function describeMove(
  move: StateTransition,
  record: TravelRuleRecord,
  isLatest: boolean,
  nameOf: (id: string) => string
): TimelineDescription {
  const people = peopleOf(move, nameOf)
  const by = people ? ` ${people}` : ''
  const noteOf = (reason: string | null) =>
    reason !== null && Object.hasOwn(TRAVEL_RULE_NOTE_LABELS, reason)
      ? `${TRAVEL_RULE_NOTE_LABELS[reason as TravelRuleApproveNote]}.`
      : ''
  const step = (
    title: string,
    description = '',
    tone: TimelineDescription['tone'] = 'done'
  ): TimelineDescription => ({
    state: move.toState,
    title,
    ...(description.trim() ? { description: description.trim() } : {}),
    tone,
  })
  switch (move.toState) {
    case 'recorded':
      return move.fromState === null
        ? step('Recorded with the send')
        : step('Sent back to be looked up again', by)
    case 'sent':
      return move.fromState === 'in_review'
        ? step('Asked about the same message again', by)
        : step(
            'Details sent to the provider',
            record.providerName ? `${record.providerName}.` : ''
          )
    case 'in_review':
      return step(
        'Waits for a person',
        `${TRAVEL_RULE_REVIEW_COPY[move.reason as TravelRuleReviewReason].label}.`,
        isLatest ? 'attention' : 'done'
      )
    case 'satisfied':
      return record.method === 'approved'
        ? step('Approved', `${noteOf(move.reason)}${by}`)
        : step(
            'Satisfied',
            record.method
              ? `${TRAVEL_RULE_METHOD_LABELS[record.method]}.`
              : undefined
          )
    case 'declined':
      return move.actorId
        ? step('Rejected', `${noteOf(move.reason)}${by}`, 'failed')
        : step(
            'Declined',
            `${TRAVEL_RULE_DECLINE_LABELS[move.reason as TravelRuleDeclineReason]}.`,
            'failed'
          )
    default:
      return step('Cancelled', 'The send ended first.', 'failed')
  }
}

/**
 * Everything the detail screen shows of a record. The names are read
 * only for a person who may decide records, and only by a read: the
 * answer of a write is kept for a replay, and leaves them out.
 */
export async function travelRuleView(
  tx: Tx,
  input: {
    record: TravelRuleRecord
    transfer: Transfer
    auth: AuthAdapter
    viewer: TravelRuleViewer
    answers: 'read' | 'write'
  }
): Promise<TravelRuleBody> {
  const { record, transfer, auth, viewer } = input
  const [{ customer, address }] = await tx
    .select({ customer: customers, address: withdrawalDestinations.address })
    .from(customers)
    .innerJoin(
      withdrawalDestinations,
      eq(withdrawalDestinations.id, transfer.destinationId!)
    )
    .where(eq(customers.id, record.customerId))
  const moves = await timelineOf(tx, TRAVEL_RULE_AGGREGATE, record.transferId)
  const users = await usersById(
    tx,
    auth,
    moves.flatMap((move) => [move.actorId, requesterOf(move)])
  )
  const nameOf = (id: string) => users.get(id)?.name ?? id
  // The rows about the record. The others are on the page of the send,
  // and name the customer as the one who asked for it
  const trail = await auditTrail(tx, {
    targetType: 'transfer',
    targetId: record.transferId,
    permissions: viewer.permissions,
    auth,
  })

  const mayDecide = viewer.permissions.includes(TRAVEL_RULE_DECIDE_PERMISSION)
  const parties = await partiesOf(tx, record.transferId)
  const names: TravelRuleBody['names'] = !mayDecide
    ? { status: 'not_permitted' }
    : input.answers === 'write'
      ? { status: 'left_out' }
      : parties
        ? {
            status: 'shown',
            originator: parties.originatorName,
            recipient: parties.recipientName,
          }
        : { status: 'deleted' }

  return {
    ...summaryOf(record, transfer),
    reviewMeaning:
      record.reviewReason &&
      TRAVEL_RULE_REVIEW_COPY[record.reviewReason].meaning,
    address: maskCounterpartyReference(address),
    thresholds: {
      exchangeFrom: acusd(record.exchangeFrom),
      controlFrom: acusd(record.controlFrom),
    },
    assessment:
      record.controlShown === null
        ? null
        : {
            holderName: record.assessedHolderName ?? record.assessedHolderId,
            controlShown: record.controlShown,
          },
    method: record.method,
    methodLabel: record.method && TRAVEL_RULE_METHOD_LABELS[record.method],
    declineReason: record.declineReason,
    declineLabel:
      record.declineReason && TRAVEL_RULE_DECLINE_LABELS[record.declineReason],
    exchange: record.providerReference
      ? {
          key: providerKey('travel-rule', record.transferId),
          reference: record.providerReference,
          answerDueAt: record.answerDueAt?.toISOString() ?? null,
          nextAttemptAt: record.nextAttemptAt?.toISOString() ?? null,
        }
      : null,
    names,
    namesDeleteAfter: parties?.deleteAfter?.toISOString() ?? null,
    customer: {
      id: customer.id,
      kind: customer.kind,
      status: customer.status,
      verified: customer.verifiedAt !== null,
    },
    transferState: transfer.state,
    decision:
      record.decidedBy && record.decidedAt && record.note
        ? {
            by: {
              id: record.decidedBy,
              name: users.get(record.decidedBy)?.name ?? null,
            },
            at: record.decidedAt.toISOString(),
            noteLabel: TRAVEL_RULE_NOTE_LABELS[record.note],
          }
        : null,
    approveNotes: [...approveNotesFor(record)],
    approval: await recordApproval(tx, {
      action: 'travel_rule.approve',
      subjectId: record.transferId,
      second:
        record.state === 'in_review'
          ? await secondPersonFor(tx, {
              actorId: viewer.id,
              record: transfer,
              transferId: transfer.id,
              journey: viewer.journey,
            })
          : null,
      auth,
    }),
    timeline: toTimeline(moves, (move) =>
      describeMove(move, record, move.id === moves.at(-1)?.id, nameOf)
    ),
    actions: travelRuleActionGate({
      record,
      permissions: viewer.permissions,
      actorId: viewer.id,
      customerUserId: customer.userId,
      journey: await journeyCheckOf(tx, viewer.journey, {
        type: 'transfer',
        id: record.transferId,
      }),
    }),
    auditTrail: trail && {
      ...trail,
      entries: trail.entries.filter(({ action }) =>
        action.startsWith('transfers.travel_rule.')
      ),
    },
  }
}

/** The refusal the API sends for an action the gate does not allow. */
function refusalOf(answer: Exclude<TravelRuleActionAnswer, { allowed: true }>) {
  switch (answer.reason) {
    case 'TRAVEL_RULE_NOT_IN_REVIEW':
    case 'TRAVEL_RULE_CANNOT_APPROVE':
    case 'TRAVEL_RULE_NOTHING_TO_ASK':
      return new ApiProblem({
        status: 409,
        code: answer.reason,
        detail: answer.message,
      })
    case 'TRAVEL_RULE_OWN_CUSTOMER':
      return new ApiProblem({
        status: 403,
        code: TRAVEL_RULE_ERROR_CODES.own_customer,
        detail: answer.message,
      })
    case 'TRAVEL_RULE_DECIDE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
  }
}

export type TravelRuleDecision =
  | { action: 'approve'; note: TravelRuleApproveNote }
  | { action: 'reject'; note: TravelRuleRejectNote }
  | { action: 'ask_again' }

const AUDIT_ACTIONS = {
  approve: 'transfers.travel_rule.approved',
  reject: 'transfers.travel_rule.rejected',
  ask_again: 'transfers.travel_rule.asked_again',
} as const satisfies Record<TravelRuleAction, string>

/** A send and its record, locked in the order background work takes them. */
export async function lockTravelRule(
  tx: Tx,
  transferId: string
): Promise<{ transfer: Transfer; record: TravelRuleRecord }> {
  const transfer = await lockTransfer(tx, transferId)
  const record = transfer && (await lockRecord(tx, transfer.id))
  if (!transfer || !record) throw notFound()
  return { transfer, record }
}

/**
 * Every check of a decision, on a send and a record the caller has
 * locked:
 *
 * 1. One about the person's own account is 404, before anything else is
 *    said about it.
 * 2. Compare the version the person looked at: an old copy is 409
 *    STALE_RECORD. Of two people who decide at once, the second gets it.
 * 3. Ask the gate, with the person's roles read again here.
 * 4. Check that the note of an approval fits the record.
 */
export async function checkTravelRuleDecision(
  tx: Tx,
  input: {
    transfer: Transfer
    record: TravelRuleRecord
    decision: TravelRuleDecision
    expectedVersion: number
    viewer: Pick<TravelRuleViewer, 'id' | 'journey'>
  }
): Promise<{ customerUserId: string; viewer: TravelRuleViewer }> {
  const { transfer, record, decision } = input
  const [customer] = await tx
    .select({ userId: customers.userId })
    .from(customers)
    .where(eq(customers.id, record.customerId))
  if (customer.userId === input.viewer.id) throw notFound()

  assertFresh(record.version, input.expectedVersion)
  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = { ...input.viewer, permissions }
  const answer = travelRuleActionGate({
    record,
    permissions,
    actorId: viewer.id,
    customerUserId: customer.userId,
    journey: await journeyCheckOf(tx, viewer.journey, {
      type: 'transfer',
      id: transfer.id,
    }),
  })[decision.action]
  if (!answer.allowed) throw refusalOf(answer)
  if (
    decision.action === 'approve' &&
    !approveNotesFor(record).includes(decision.note)
  ) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [{ path: 'note', message: 'This note does not fit the record.' }],
    })
  }
  return { customerUserId: customer.userId, viewer }
}

/**
 * Acts on a record that passed checkTravelRuleDecision. An approval
 * satisfies the record and takes the send on through the last checks
 * before the payout. A rejection ends the send and gives the money back.
 * Asking again hands the record back to background work, under the same
 * message if there is one.
 */
export async function executeTravelRuleDecision(
  tx: Tx,
  input: {
    transfer: Transfer
    record: TravelRuleRecord
    decision: TravelRuleDecision
    actorId: string
    now: Date
    requestId: string
    /** The request this carries out, when a second person approved it. */
    approved?: ApprovedRequest
  }
): Promise<void> {
  const { transfer, record, decision, now, requestId, approved } = input
  const actor = { type: 'operator', id: input.actorId } as const
  const person = { actor, requestId }
  let to: 'satisfied' | 'declined' | 'sent' | 'recorded'
  if (decision.action === 'ask_again') {
    const steps = record.steps + 1
    // A provider that has the message is asked about that one
    to = record.providerReference === null ? 'recorded' : 'sent'
    await moveRecord(tx, record, {
      ...person,
      to,
      changes: {
        steps,
        reviewReason: null,
        reviewAt: null,
        // Anything else is looked up anew
        ...(to === 'sent'
          ? answerTimes(now)
          : {
              assessedHolderId: null,
              assessedHolderName: null,
              controlShown: null,
            }),
      },
    })
    // Whoever asks again has decided after every freeze there was. Only the
    // next one stops this step. The payout has a stop of its own
    const { freezes } = await holdStanding(tx, transfer.customerId)
    await append(tx, travelRuleDueEvent(transfer.id, steps, freezes))
    // Moves nothing, and is posted all the same: a rejection that was lost
    // may be on its way to give the money back (moveTransfer)
    await post(tx, aboutOf(transfer))
  } else {
    to = decision.action === 'approve' ? 'satisfied' : 'declined'
    await moveRecord(tx, record, {
      ...person,
      to,
      reason: decision.note,
      detail: { ...approved },
      changes: {
        ...(to === 'satisfied' ? { method: 'approved' as const } : {}),
        note: decision.note,
        decidedBy: input.actorId,
        decidedAt: now,
      },
    })
  }
  await writeAudit(tx, {
    actor,
    action: AUDIT_ACTIONS[decision.action],
    entity: { type: 'transfer', id: transfer.id },
    severity: 'high',
    trigger: 'api',
    requestId,
    before: { state: 'in_review', reason: record.reviewReason },
    after: {
      state: to,
      ...('note' in decision ? { note: decision.note } : {}),
      ...approved,
    },
  })
  if (decision.action === 'approve') {
    await clearForPayout(tx, transfer, {
      ...person,
      reason: TRANSFER_REASONS.travel_rule_satisfied,
      detail: { method: 'approved', ...approved },
    })
  } else if (decision.action === 'reject') {
    await failTransfer(tx, transfer, {
      ...person,
      to: 'rejected',
      reason: TRANSFER_REASONS.travel_rule_rejected,
      now,
    })
  }
}

/**
 * A person's decision on a record, in the route's transaction: lock the
 * send and its record, check (checkTravelRuleDecision), and act
 * (executeTravelRuleDecision). An approval that needs a second person is
 * filed as a request instead, and the record stays in review.
 *
 * The caller starts the background work once this returns.
 */
export async function decideTravelRuleRequest(
  tx: Tx,
  input: {
    transferId: string
    decision: TravelRuleDecision
    /** The page said that this only asks (secondPersonForAction). */
    onlyAsk?: boolean
    expectedVersion: number
    viewer: TravelRuleViewer
    auth: AuthAdapter
    now: Date
    requestId: string
  }
): Promise<{ asked: boolean; body: TravelRuleBody }> {
  const locked = await lockTravelRule(tx, input.transferId)
  const { transfer, record } = locked
  const { customerUserId, viewer } = await checkTravelRuleDecision(tx, {
    ...input,
    ...locked,
  })
  const second =
    input.decision.action === 'approve'
      ? await secondPersonForAction(tx, {
          actorId: viewer.id,
          record: transfer,
          transferId: transfer.id,
          journey: viewer.journey,
          onlyAsk: input.onlyAsk,
        })
      : null
  if (input.decision.action === 'approve' && second?.needed) {
    await fileApproval(tx, {
      ask: {
        action: 'travel_rule.approve',
        payload: { note: input.decision.note, ...second.addedUp },
      },
      subject: {
        id: record.transferId,
        version: record.version,
        aboutUserId: customerUserId,
        money: transfer,
      },
      requestedBy: viewer.id,
      now: input.now,
      requestId: input.requestId,
    })
    return {
      asked: true,
      body: await travelRuleView(tx, {
        ...locked,
        auth: input.auth,
        viewer,
        answers: 'write',
      }),
    }
  }
  await executeTravelRuleDecision(tx, {
    ...input,
    ...locked,
    actorId: viewer.id,
  })

  // Read back, with every change of this transaction in it
  return {
    asked: false,
    body: await travelRuleView(tx, {
      ...(await findTravelRule(tx, input.transferId, viewer.id)),
      auth: input.auth,
      viewer,
      answers: 'write',
    }),
  }
}
