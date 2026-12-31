import 'server-only'

import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  min,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import { holdActionGate, type HoldActionAnswer } from '~domain/compliance/gate'
import { holdOpsCopy } from '~domain/compliance/hold-copy'
import { holdDetailsForOps } from '~domain/compliance/hold-details'
import {
  HOLD_AGGREGATE,
  HOLD_ERROR_CODES,
  HOLD_NOTE_LABELS,
  type HoldAction,
  type HoldReason,
  type HoldNote,
  type HoldRejectNote,
  type HoldReleaseNote,
  type HoldState,
} from '~domain/compliance/holds'
import type { TimelineDescription } from '~domain/shared/timeline'
import { API_ERROR_CODES } from '~lib/api/problem'
import { secondPersonFor, secondPersonForAction } from '~server/approvals/alone'
import {
  fileApproval,
  peopleOf,
  recordApproval,
  requesterOf,
} from '~server/approvals/store'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import { businessNameOf } from '~server/customers/legal-name'
import type { Executor, Tx } from '~server/db/client'
import { customers, screeningHolds } from '~server/db/schema'
import { auditTrail } from '~server/ops/audit-trail'
import { notOwnedBy } from '~server/ops/own-records'
import { usersById } from '~server/ops/people'
import type {
  HoldListFilter,
  holdSchema,
  holdSummarySchema,
} from '~server/http/contracts/holds'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { assertFresh } from '~server/http/fresh'
import {
  journeyCheckOf,
  otherTourProblem,
  type JourneyCaller,
} from '~server/demo/journeys'
import { ApiProblem } from '~server/http/problem'
import { timelineOf, toTimeline } from '~server/transitions'
import {
  declaredWallet,
  type DeclarationReader,
} from '~server/travel-rule/declared'

import {
  decideHold,
  holdAmount,
  HoldAlreadyDecidedError,
  lockHold,
  type DecideHoldInput,
  type ScreeningHold,
} from './holds'

/**
 * What the ops console reads and does with holds, for the routes under
 * /api/ops/v1/holds. The rules of a decision are in decideHold and in
 * the action gate. This file adds the shapes the API sends, the paging
 * of the list, and the order of the checks a request goes through.
 */

export type HoldSummaryBody = z.input<typeof holdSummarySchema>
export type HoldBody = z.input<typeof holdSchema>
type HoldFinding = Pick<
  HoldBody,
  'reason' | 'reasonLabel' | 'details' | 'declared'
>

/** The person asking, as the gate needs them. */
export interface HoldViewer {
  id: string
  permissions: readonly Permission[]
  /** In demo mode, the journey of the caller's browser. */
  journey?: JourneyCaller | null
}

/** In demo mode, the journey of the hold's subject and the caller's. */
function holdJourney(db: Executor, hold: ScreeningHold, viewer: HoldViewer) {
  return journeyCheckOf(db, viewer.journey, {
    type: hold.subjectType,
    id: hold.subjectId,
  })
}

export const HOLD_PAGE_SIZE = 25

/** A hold by its id, or null when there is none this user may see. */
export async function findHoldFor(
  db: Executor,
  holdId: string,
  viewerId: string
): Promise<ScreeningHold | null> {
  const [hold] = await db
    .select()
    .from(screeningHolds)
    .where(
      and(
        eq(screeningHolds.id, holdId),
        notOwnedBy(viewerId, screeningHolds.customerId)
      )
    )
  return hold ?? null
}

function holdFactsOf(
  hold: ScreeningHold
): Omit<HoldSummaryBody, 'customerName'> {
  return {
    id: hold.id,
    state: hold.state,
    reason: hold.reason,
    reasonLabel: holdOpsCopy(hold.reason).label,
    subject: { type: hold.subjectType, id: hold.subjectId },
    customerId: hold.customerId,
    direction: hold.direction,
    asset: hold.asset,
    amount: holdAmount(hold),
    counterparty:
      hold.counterpartyKind && hold.counterpartyReference
        ? { kind: hold.counterpartyKind, reference: hold.counterpartyReference }
        : null,
    openedAt: hold.createdAt.toISOString(),
    decidedAt: hold.decidedAt?.toISOString() ?? null,
    version: hold.version,
  }
}

export const holdSummaryOf = (
  hold: ScreeningHold,
  /** What the customer is called (customerNames). */
  customerName: string | null
): HoldSummaryBody => ({ ...holdFactsOf(hold), customerName })

/**
 * Why it was held, with what the customer said of the wallet, for whoever
 * decides on it: on the page of the hold, and on the one of the request for
 * a second person.
 */
export async function holdFindingOf(
  db: Executor,
  hold: ScreeningHold,
  reader: DeclarationReader
): Promise<HoldFinding> {
  return {
    reason: hold.reason,
    reasonLabel: holdOpsCopy(hold.reason).label,
    // Codes and plain facts only, never a provider's own words
    details: holdDetailsForOps(hold.details),
    declared: await declaredWallet(db, hold.subjectId, reader),
  }
}

// The list

/** Where a page ends: the sort time and id of its last hold. */
interface HoldCursor {
  filter: HoldListFilter
  /** The reason the list is narrowed to, if any. */
  reason?: HoldReason | null
  at: string
  id: string
}

/**
 * The filters are the list: the state, and the reason when there is
 * one. A cursor of a list without a reason reads as before. See
 * src/server/http/cursor.ts.
 */
const listOf = (filter: HoldListFilter, reason?: HoldReason | null) =>
  reason ? `${filter}:${reason}` : filter

export function encodeHoldCursor(cursor: HoldCursor): string {
  return encodeCursor(
    { at: new Date(cursor.at), id: cursor.id },
    listOf(cursor.filter, cursor.reason)
  )
}

/** The cursor, or null for one this server did not write for this list. */
export function decodeHoldCursor(
  text: string,
  filter: HoldListFilter,
  reason: HoldReason | null = null
): HoldCursor | null {
  const cursor = decodeCursor(text, listOf(filter, reason))
  return (
    cursor && { filter, reason, at: cursor.at.toISOString(), id: cursor.id }
  )
}

const DECIDED_STATES: Record<
  Exclude<HoldListFilter, 'open'>,
  Exclude<HoldState, 'open'>[]
> = {
  released: ['released'],
  rejected: ['rejected'],
  decided: ['released', 'rejected'],
}

export interface HoldPage {
  holds: ScreeningHold[]
  nextCursor: string | null
}

/**
 * One page of the holds this user may see. Open holds come oldest
 * first, so the one that has waited longest is on top. Decided holds
 * come newest decision first. A reason narrows the list to the holds
 * opened for it. Holds about the user are left out.
 *
 * The cursor is the sort time and the id of the last hold of the page,
 * and the next page starts after it. Times are kept to the millisecond,
 * so the time in the cursor names a row exactly.
 */
export async function listHolds(
  db: Executor,
  input: {
    filter: HoldListFilter
    /** Only the holds opened for this reason. Every reason when null. */
    reason?: HoldReason | null
    cursor: HoldCursor | null
    limit: number
    /** The user asking. */
    viewerId: string
  }
): Promise<HoldPage> {
  const { filter, cursor, limit } = input
  const t = screeningHolds
  const open = filter === 'open'
  const sortAt = open ? t.createdAt : t.decidedAt

  const conditions: SQL[] = [
    open ? eq(t.state, 'open') : inArray(t.state, DECIDED_STATES[filter]),
    notOwnedBy(input.viewerId, screeningHolds.customerId),
  ]
  if (input.reason) conditions.push(eq(t.reason, input.reason))
  if (cursor) {
    const after = sql`(${cursor.at}::timestamptz, ${cursor.id}::uuid)`
    conditions.push(
      open
        ? sql`(${sortAt}, ${t.id}) > ${after}`
        : sql`(${sortAt}, ${t.id}) < ${after}`
    )
  }

  const rows = await db
    .select()
    .from(t)
    .where(and(...conditions))
    .orderBy(...(open ? [asc(sortAt), asc(t.id)] : [desc(sortAt), desc(t.id)]))
    .limit(limit + 1)

  const holds = rows.slice(0, limit)
  const last = holds.at(-1)
  const lastAt = last && (open ? last.createdAt : last.decidedAt)
  return {
    holds,
    nextCursor:
      rows.length > limit && last && lastAt
        ? encodeHoldCursor({
            filter,
            reason: input.reason,
            at: lastAt.toISOString(),
            id: last.id,
          })
        : null,
  }
}

/** How many open holds wait, and since when the oldest one has. */
export interface OpenHoldCount {
  open: number
  oldestAt: Date | null
}

/**
 * The open holds this user may see, counted as the list counts them:
 * holds about the user are left out. For the console's home.
 */
export async function countOpenHolds(
  db: Executor,
  viewerId: string
): Promise<OpenHoldCount> {
  const [row] = await db
    .select({
      open: count(),
      oldestAt: min(screeningHolds.createdAt),
    })
    .from(screeningHolds)
    .where(
      and(
        eq(screeningHolds.state, 'open'),
        notOwnedBy(viewerId, screeningHolds.customerId)
      )
    )
  return { open: row.open, oldestAt: row.oldestAt ?? null }
}

// One hold

/**
 * Everything the detail screen shows of a hold: the movement as it was
 * screened, the customer, the moves in words for ops, for each action
 * whether this viewer may take it now, and the audit trail for a viewer
 * whose roles read the audit log.
 *
 * It reads the customer and the moves after the hold. Pass a
 * transaction that sees one moment: readSnapshot for a read, or the
 * transaction of a decision that holds the row's lock.
 */
export async function holdView(
  db: Executor,
  input: {
    hold: ScreeningHold
    auth: AuthAdapter
    viewer: HoldViewer
    answers: 'read' | 'write'
  }
): Promise<HoldBody> {
  const { hold, auth, viewer } = input
  const [customer] = await db
    .select()
    .from(customers)
    .where(eq(customers.id, hold.customerId))
  if (!customer) {
    // A foreign key keeps the customer of every hold
    throw new Error(`Hold ${hold.id} points at a customer that is missing`)
  }

  const moves = await timelineOf(db, HOLD_AGGREGATE, hold.id)
  const users = await usersById(db, auth, [
    customer.userId,
    ...(hold.decidedBy ? [hold.decidedBy] : []),
    ...moves.flatMap((move) =>
      move.actorType === 'operator' ? [move.actorId, requesterOf(move)] : []
    ),
  ])
  const user = users.get(customer.userId) ?? null
  const nameOf = (id: string) => users.get(id)?.name ?? null
  const reason = holdOpsCopy(hold.reason)

  const timeline = toTimeline(moves, (move): TimelineDescription | null => {
    switch (move.toState) {
      // Staff read the hold's own states: this timeline is for ops
      case 'open':
        return {
          state: 'open',
          title: 'Held for review',
          description: `${reason.label}.`,
          tone: hold.state === 'open' ? 'attention' : 'done',
        }
      case 'released':
      case 'rejected': {
        // A release from before one was asked for has no note
        const note = move.reason as HoldNote | null
        const label = note ? HOLD_NOTE_LABELS[note] : undefined
        const released = move.toState === 'released'
        return {
          state: move.toState,
          title: released ? 'Released' : 'Rejected',
          description: [label && `${label}.`, peopleOf(move, nameOf)]
            .filter(Boolean)
            .join(' '),
          tone: released ? 'done' : 'failed',
        }
      }
      default:
        return null
    }
  })

  return {
    ...holdFactsOf(hold),
    ...(await holdFindingOf(db, hold, {
      permissions: viewer.permissions,
      answers: input.answers,
    })),
    reasonMeaning: reason.meaning,
    providerReference: hold.providerReference,
    customer: {
      id: customer.id,
      userId: customer.userId,
      name: user?.name ?? null,
      email: user?.email ?? null,
      businessName: await businessNameOf(db, customer),
      status: customer.status,
      verified: customer.verifiedAt !== null,
    },
    decision:
      hold.decidedBy && hold.decidedAt
        ? {
            by: { id: hold.decidedBy, name: nameOf(hold.decidedBy) },
            at: hold.decidedAt.toISOString(),
            note: hold.note,
            noteLabel: hold.note ? HOLD_NOTE_LABELS[hold.note] : null,
          }
        : null,
    timeline,
    actions: holdActionGate({
      hold,
      permissions: viewer.permissions,
      actorId: viewer.id,
      customerUserId: customer.userId,
      journey: await holdJourney(db, hold, viewer),
    }),
    approval: await recordApproval(db, {
      action: 'hold.release',
      subjectId: hold.id,
      second:
        hold.state === 'open'
          ? await secondPersonFor(db, {
              actorId: viewer.id,
              record: hold,
              // What is held is a transfer
              transferId: hold.subjectId,
              journey: viewer.journey,
            })
          : null,
      auth,
    }),
    auditTrail: await auditTrail(db, {
      targetType: 'screening_hold',
      targetId: hold.id,
      permissions: viewer.permissions,
      auth,
    }),
  }
}

/** A hold by id, or 404. */
export function holdOr404<T>(hold: T | null): T {
  if (!hold) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no hold with this id.',
    })
  }
  return hold
}

/** The refusal the API sends for an action the gate does not allow. */
function refusalOf(answer: Exclude<HoldActionAnswer, { allowed: true }>) {
  switch (answer.reason) {
    case 'HOLD_DECIDED':
      return new ApiProblem({
        status: 409,
        code: HOLD_ERROR_CODES.decided,
        detail: answer.message,
      })
    case 'HOLD_OWN_CUSTOMER':
      return new ApiProblem({
        status: 403,
        code: HOLD_ERROR_CODES.own_customer,
        detail: answer.message,
      })
    case 'HOLD_DECIDE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
  }
}

/** The hold and the person who decides it, once every check has passed. */
interface CheckedDecision {
  hold: ScreeningHold
  customerUserId: string
  viewer: HoldViewer
}

/**
 * Every check of a decision, on a hold the caller has locked:
 *
 * 1. A hold about the person's own account is 404, before anything else
 *    is said about it.
 * 2. Compare the version the person looked at. An old copy is 409
 *    STALE_RECORD: reloading shows them what changed.
 * 3. Ask the action gate, with the person's roles read again in this
 *    transaction: the permission was checked before it began, and a
 *    role taken away since is seen here. A decided hold is 409
 *    HOLD_DECIDED. In demo mode, a hold of another visitor's tour is
 *    403 DEMO_OTHER_TOUR.
 */
export async function checkHoldDecision(
  tx: Tx,
  input: {
    hold: ScreeningHold
    action: HoldAction
    expectedVersion: number
    viewer: Pick<HoldViewer, 'id' | 'journey'>
  }
): Promise<CheckedDecision> {
  const { hold } = input
  // First of all: a hold about the person's own account does not exist
  // to them, as in the read. Nothing else may tell them what became of it.
  const [customer] = await tx
    .select({ userId: customers.userId })
    .from(customers)
    .where(eq(customers.id, hold.customerId))
  if (customer.userId === input.viewer.id) holdOr404(null)

  assertFresh(hold.version, input.expectedVersion)
  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = {
    id: input.viewer.id,
    permissions,
    journey: input.viewer.journey,
  }
  const answer = holdActionGate({
    hold,
    permissions,
    actorId: viewer.id,
    customerUserId: customer.userId,
    journey: await holdJourney(tx, hold, viewer),
  })[input.action]
  if (!answer.allowed) throw refusalOf(answer)
  return { hold, customerUserId: customer.userId, viewer }
}

/**
 * Decides a hold that passed checkHoldDecision: the state, the
 * transitions log, an audit row at high severity and the event for the
 * flow, all in this transaction.
 */
export async function executeHoldDecision(
  tx: Tx,
  input: DecideHoldInput
): Promise<ScreeningHold> {
  try {
    return await decideHold(tx, input)
  } catch (error) {
    // The outbox has this hold's decision already. The route's
    // transaction rolls back, and the person is told as for any hold
    // that was decided.
    if (error instanceof HoldAlreadyDecidedError) {
      throw new ApiProblem({
        status: 409,
        code: HOLD_ERROR_CODES.decided,
        detail: 'This hold was decided already. A hold is decided once.',
      })
    }
    throw error
  }
}

/** What was decided, with why from the list of that decision. */
export type HoldDecision =
  | { action: 'release'; note: HoldReleaseNote; onlyAsk?: boolean }
  | { action: 'reject'; note: HoldRejectNote }

export type DecideRequest = HoldDecision & {
  holdId: string
  expectedVersion: number
  viewer: HoldViewer
  auth: AuthAdapter
  now: Date
  requestId: string
}

/**
 * A person's decision on a hold, as the release and reject routes take
 * it, in the route's transaction: lock the row, so two decisions happen
 * one after the other, check (checkHoldDecision), and decide
 * (executeHoldDecision). A release that needs a second person is filed
 * as a request instead, with its reason, and the hold stays as it is.
 *
 * The caller starts the background work once this returns.
 */
export async function decideHoldRequest(
  tx: Tx,
  input: DecideRequest
): Promise<{ asked: boolean; body: HoldBody }> {
  const { hold, customerUserId, viewer } = await checkHoldDecision(tx, {
    ...input,
    hold: holdOr404(await lockHold(tx, input.holdId)),
  })
  const second =
    input.action === 'release'
      ? await secondPersonForAction(tx, {
          actorId: viewer.id,
          record: hold,
          transferId: hold.subjectId,
          journey: viewer.journey,
          onlyAsk: input.onlyAsk,
        })
      : null
  if (input.action === 'release' && second?.needed) {
    await fileApproval(tx, {
      ask: {
        action: 'hold.release',
        payload: {
          direction: hold.direction,
          note: input.note,
          ...second.addedUp,
        },
      },
      subject: {
        id: hold.id,
        version: hold.version,
        aboutUserId: customerUserId,
        money: hold,
      },
      requestedBy: viewer.id,
      now: input.now,
      requestId: input.requestId,
    })
    return {
      asked: true,
      body: await holdView(tx, {
        hold,
        auth: input.auth,
        viewer,
        answers: 'write',
      }),
    }
  }
  const decided = await executeHoldDecision(tx, {
    hold,
    action: input.action,
    note: input.note,
    actorId: viewer.id,
    at: input.now,
    requestId: input.requestId,
  })
  return {
    asked: false,
    body: await holdView(tx, {
      hold: decided,
      auth: input.auth,
      viewer,
      answers: 'write',
    }),
  }
}
