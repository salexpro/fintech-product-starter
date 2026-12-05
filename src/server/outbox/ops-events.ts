import 'server-only'

import { and, asc, eq, ne, sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'

import { retryWindowMs } from '~domain/outbox/backoff'
import { lastErrorInWords } from '~domain/outbox/last-error'
import {
  journeyCheckOf,
  journeyRecordOf,
  type JourneyCaller,
} from '~server/demo/journeys'
import { demoMode } from '~server/demo/mode'
import {
  DEFAULT_MAX_ATTEMPTS,
  OUTBOX_STATUSES,
  type OutboxStatus,
} from '~domain/outbox/events'
import {
  outboxEventGate,
  type OutboxRequeueNote,
} from '~domain/outbox/ops-gate'
import { API_ERROR_CODES } from '~lib/api/problem'
import { decodeRowCursor, encodeRowCursor } from '~server/audit/ops-cursor'
import { recordRef } from '~server/audit/ops-links'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Executor, Tx } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'
import type {
  OutboxListStatus,
  outboxEventSchema,
  outboxEventSummarySchema,
  outboxSummarySchema,
} from '~server/http/contracts/ops-system'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { auditTrail } from '~server/ops/audit-trail'
import { eventNotAboutViewer } from '~server/ops/own-records'

import { outboxHandlers, type HandlerRegistry } from './handlers'
import { outboxRefusal, type OpsViewer } from './ops-shared'
import { listSwitches } from './ops-switches'
import { requeueDead } from './requeue'

/**
 * What the ops console reads and does with outbox events, for the
 * routes under /api/ops/v1/outbox. Requeueing is requeueDead's job:
 * this adds the shapes the API sends, the paging of the list, the
 * version check and the gate.
 *
 * An event of one of the person asking's own customer records is left
 * out of the list and of the summary's counts, and its page and its
 * requeue answer 404 (eventNotAboutViewer).
 */

export type OutboxEventSummaryBody = z.input<typeof outboxEventSummarySchema>
export type OutboxEventBody = z.input<typeof outboxEventSchema>
export type OutboxSummaryBody = z.input<typeof outboxSummarySchema>

export type OutboxEventRow = typeof outboxEvents.$inferSelect

export const OUTBOX_PAGE_SIZE = 25

/** The most audit rows an event's detail shows. */
const TRAIL_LIMIT = 50

const STATUS_RANK: Record<OutboxStatus, number> = {
  pending: 0,
  processing: 1,
  done: 2,
  dead: 3,
}

/**
 * What stands in for the row version an event does not have, so a
 * requeue can tell that the event moved since the person looked.
 *
 * The drain changes these rows all the time, so a version trigger
 * there would only add writes. A drain moves an event's attempts and
 * status, and a requeue starts its attempts again and adds one to
 * `requeues`. So the number is
 *
 *     requeues * 4 * (maxAttempts + 1) + attempts * 4 + rank + 1
 *
 * with the rank of the status: pending 0, processing 1, done 2, dead
 * 3. Within one set of attempts each pair of attempts and status has
 * its own number, and every number after a requeue is above every one
 * before it. So an event that died again never reads as the copy taken
 * before its requeue, though every dead event of a type stops at the
 * same number of attempts. Within one set it is not a counter: a retry
 * takes an event from processing back to pending. It is only ever
 * compared, under the row's lock.
 *
 * `maxAttempts` is the type's, as the drain uses it. An event holds no
 * more attempts than that, unless a later release lowered the number.
 */
export function outboxEventVersion(
  event: { status: OutboxStatus; attempts: number; requeues: number },
  maxAttempts: number
): number {
  return (
    event.requeues * 4 * (maxAttempts + 1) +
    event.attempts * 4 +
    STATUS_RANK[event.status] +
    1
  )
}

const maxAttemptsOf = (registry: HandlerRegistry, type: string) =>
  registry.optionsOf(type).maxAttempts ?? DEFAULT_MAX_ATTEMPTS

/** An id in a payload: a key named id or ending in Id, holding text. */
const ID_KEY = /^(id|[a-z][A-Za-z0-9]*Id)$/

/**
 * The ids of a payload, and nothing else of it: a payload may carry
 * anything its flow stored, and ops needs only what to look up.
 */
export function payloadIdsOf(
  payload: Record<string, unknown>
): { key: string; value: string }[] {
  return Object.entries(payload).flatMap(([key, value]) =>
    ID_KEY.test(key) && typeof value === 'string' && value.length <= 200
      ? [{ key, value }]
      : []
  )
}

export function outboxEventSummaryOf(
  event: OutboxEventRow,
  registry: HandlerRegistry = outboxHandlers
): OutboxEventSummaryBody {
  return {
    eventId: event.eventId,
    type: event.type,
    aggregate: recordRef(event.aggregateType, event.aggregateId),
    status: event.status,
    attempts: event.attempts,
    maxAttempts: maxAttemptsOf(registry, event.type),
    nextAttemptAt: event.nextAttemptAt.toISOString(),
    createdAt: event.createdAt.toISOString(),
    processedAt: event.processedAt?.toISOString() ?? null,
  }
}

// The summary

/** Counts by status and by type, the oldest pending event, the switches. */
export async function outboxSummary(
  db: Executor,
  input: { viewer: OpsViewer; auth: AuthAdapter; registry?: HandlerRegistry }
): Promise<OutboxSummaryBody> {
  const registry = input.registry ?? outboxHandlers
  const notOwn = eventNotAboutViewer(input.viewer.id)
  const rows = await db
    .select({
      type: outboxEvents.type,
      status: outboxEvents.status,
      count: sql<number>`count(*)::int`,
    })
    .from(outboxEvents)
    .where(notOwn)
    .groupBy(outboxEvents.type, outboxEvents.status)

  const zero = () => ({ pending: 0, processing: 0, done: 0, dead: 0 })
  const counts = zero()
  const byType = new Map<string, ReturnType<typeof zero>>()
  for (const row of rows) {
    if (!OUTBOX_STATUSES.includes(row.status)) continue
    counts[row.status] += row.count
    const ofType = byType.get(row.type) ?? zero()
    ofType[row.status] += row.count
    byType.set(row.type, ofType)
  }

  // The database's clock, which wrote created_at
  const [oldest] = await db
    .select({
      eventId: outboxEvents.eventId,
      type: outboxEvents.type,
      createdAt: outboxEvents.createdAt,
      ageSeconds: sql<number>`greatest(0, floor(extract(epoch from now() - ${outboxEvents.createdAt})))::int`,
    })
    .from(outboxEvents)
    .where(and(eq(outboxEvents.status, 'pending'), notOwn))
    .orderBy(asc(outboxEvents.id))
    .limit(1)

  const handled = new Set(registry.types())
  return {
    counts,
    byType: [...byType.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([type, ofType]) => ({
        type,
        handled: handled.has(type),
        ...ofType,
      })),
    oldestPending: oldest
      ? {
          eventId: oldest.eventId,
          type: oldest.type,
          createdAt: oldest.createdAt.toISOString(),
          ageSeconds: oldest.ageSeconds,
        }
      : null,
    handlerTypes: [...handled].sort(),
    switches: await listSwitches(db, { ...input, registry }),
  }
}

// The list

/**
 * Where a page ends. Dead events come first, so the position is the
 * group (dead or the rest) and the event's place in the outbox. The
 * group is the list the shared codec ties the cursor to.
 */
interface EventCursor {
  dead: boolean
  id: bigint
}

const cursorList = (dead: boolean) => (dead ? 'outbox:dead' : 'outbox:rest')

export function encodeEventCursor(event: OutboxEventRow): string {
  return encodeRowCursor(
    { id: event.id, at: event.createdAt },
    cursorList(event.status === 'dead')
  )
}

/** The cursor, or null for one this server did not write for the list. */
export function decodeEventCursor(text: string): EventCursor | null {
  for (const dead of [true, false]) {
    const id = decodeRowCursor(text, cursorList(dead))
    if (id !== null) return { dead, id }
  }
  return null
}

export interface EventListFilters {
  status: OutboxListStatus
  type?: string
  aggregateType?: string
  aggregateId?: string
}

/**
 * One page of events: dead ones first, then the rest, each group in the
 * order the events were appended, so the event that has waited longest
 * comes first. The cursor is the group and the id of the page's last
 * event, and the next page starts after it.
 */
export async function listEvents(
  db: Executor,
  input: EventListFilters & {
    cursor: EventCursor | null
    limit: number
    registry?: HandlerRegistry
    /** The person asking. Events of their own records are left out. */
    viewerId: string
  }
): Promise<{ events: OutboxEventSummaryBody[]; nextCursor: string | null }> {
  const t = outboxEvents
  const conditions: SQL[] = [eventNotAboutViewer(input.viewerId)]
  if (input.status === 'unfinished') conditions.push(ne(t.status, 'done'))
  else if (input.status !== 'all') conditions.push(eq(t.status, input.status))
  if (input.type) conditions.push(eq(t.type, input.type))
  if (input.aggregateType) {
    conditions.push(eq(t.aggregateType, input.aggregateType))
  }
  if (input.aggregateId) conditions.push(eq(t.aggregateId, input.aggregateId))

  const { cursor } = input
  if (cursor) {
    conditions.push(
      cursor.dead
        ? sql`((${t.status} = 'dead' and ${t.id} > ${cursor.id}) or ${t.status} <> 'dead')`
        : sql`(${t.status} <> 'dead' and ${t.id} > ${cursor.id})`
    )
  }

  const rows = await db
    .select()
    .from(t)
    .where(and(...conditions))
    .orderBy(sql`(${t.status} = 'dead') desc`, asc(t.id))
    .limit(input.limit + 1)

  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    events: page.map((event) => outboxEventSummaryOf(event, input.registry)),
    nextCursor:
      rows.length > input.limit && last ? encodeEventCursor(last) : null,
  }
}

// One event

/** An event by id, or null, also for one of the viewer's own records. */
export async function findEvent(
  db: Executor,
  eventId: string,
  viewerId: string
): Promise<OutboxEventRow | null> {
  const [event] = await db
    .select()
    .from(outboxEvents)
    .where(
      and(eq(outboxEvents.eventId, eventId), eventNotAboutViewer(viewerId))
    )
  return event ?? null
}

/**
 * The event, locked until the transaction ends. A drain running its
 * handler holds the same lock, so this waits for the run to finish.
 * Null, as for an id that names nothing, for an event of one of the
 * viewer's own records.
 */
async function lockEvent(
  tx: Tx,
  eventId: string,
  viewerId: string
): Promise<OutboxEventRow | null> {
  const [event] = await tx
    .select()
    .from(outboxEvents)
    .where(
      and(eq(outboxEvents.eventId, eventId), eventNotAboutViewer(viewerId))
    )
    .for('update')
  return event ?? null
}

/** An event by id, or 404. */
export function eventOr404<T>(event: T | null): T {
  if (!event) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no event with this id.',
    })
  }
  return event
}

/** The person asking about an event, as its gate needs them. */
export interface OutboxEventViewer extends OpsViewer {
  /** In demo mode, the journey of the caller's browser. */
  journey?: JourneyCaller | null
}

/**
 * In demo mode, the journey of the event's record and the caller's. The
 * record is the event's aggregate when it is a kind a customer write
 * makes: a transfer, an order, a conversion or an identity application.
 * A hold's decision is an event on its subject, so it is asked about
 * the subject. An event of any other record has no journey.
 */
async function eventJourney(
  db: Executor,
  event: OutboxEventRow,
  viewer: OutboxEventViewer
) {
  if (!viewer.journey) return undefined
  const record = journeyRecordOf({
    type: event.aggregateType,
    id: event.aggregateId,
  })
  if (record === null) return { record: null, caller: viewer.journey.journey }
  return journeyCheckOf(db, viewer.journey, record)
}

/**
 * Everything the detail screen shows of an event, and whether this
 * viewer may requeue it now. The error is `last_error` in the words a
 * transfer's events use (lastErrorInWords): its first line, never a
 * stack frame, and a failed provider call as a plain sentence with its
 * code, never what the provider said. The log keeps the whole chain.
 */
export async function eventView(
  db: Executor,
  input: {
    event: OutboxEventRow
    viewer: OutboxEventViewer
    auth: AuthAdapter
    registry?: HandlerRegistry
  }
): Promise<OutboxEventBody> {
  const { event, viewer } = input
  const registry = input.registry ?? outboxHandlers
  const maxAttempts = maxAttemptsOf(registry, event.type)
  const window = retryWindowMs(maxAttempts)
  const handled = registry.get(event.type) !== undefined
  return {
    ...outboxEventSummaryOf(event, registry),
    handled,
    requeues: event.requeues,
    claimedAt: event.claimedAt?.toISOString() ?? null,
    startedAt: event.startedAt?.toISOString() ?? null,
    // In the demo anyone can be staff: a database error's own words stay
    // in the log
    lastError: lastErrorInWords(event.lastError, { withhold: demoMode() }),
    payloadIds: payloadIdsOf(event.payload),
    retryWindow: {
      shortestMinutes: Math.floor(window.shortestMs / 60_000),
      longestMinutes: Math.ceil(window.longestMs / 60_000),
    },
    version: outboxEventVersion(event, maxAttempts),
    actions: outboxEventGate({
      event: { status: event.status, handled },
      permissions: viewer.permissions,
      journey: await eventJourney(db, event, viewer),
    }),
    // When it died and who requeued it, for a role that reads the log
    auditTrail: await auditTrail(db, {
      targetType: 'outbox_event',
      targetId: event.eventId,
      permissions: viewer.permissions,
      auth: input.auth,
      limit: TRAIL_LIMIT,
    }),
  }
}

export interface RequeueRequest {
  eventId: string
  expectedVersion: number
  note: OutboxRequeueNote
  viewer: OutboxEventViewer
  auth: AuthAdapter
  requestId: string
}

/**
 * A person requeueing a dead event, as the route takes it, in the
 * route's transaction:
 *
 * 1. Lock the event's row, so a drain cannot move it meanwhile. An
 *    event of one of the person's own records is 404, as for an id
 *    that names nothing, before anything else is said about it.
 * 2. Compare the version the person looked at (outboxEventVersion). An
 *    old copy is 409 STALE_RECORD.
 * 3. Ask the gate, with the person's roles read again in this
 *    transaction. An event that is not dead is 409
 *    OUTBOX_EVENT_NOT_DEAD, and one whose type has no handler in this
 *    version is 409 OUTBOX_EVENT_NOT_HANDLED. In demo mode, an event
 *    of a record another browser's tour made is 403 DEMO_OTHER_TOUR.
 * 4. requeueDead puts it back with fresh attempts and writes the audit
 *    row at high severity, with the note, in this transaction.
 *
 * The caller starts the background work once this returns.
 */
export async function requeueEventRequest(
  tx: Tx,
  input: RequeueRequest
): Promise<OutboxEventBody> {
  const event = eventOr404(await lockEvent(tx, input.eventId, input.viewer.id))
  const registry = outboxHandlers
  assertFresh(
    outboxEventVersion(event, maxAttemptsOf(registry, event.type)),
    input.expectedVersion
  )

  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = {
    id: input.viewer.id,
    permissions,
    journey: input.viewer.journey,
  }
  const answer = outboxEventGate({
    event: {
      status: event.status,
      handled: registry.get(event.type) !== undefined,
    },
    permissions,
    journey: await eventJourney(tx, event, viewer),
  }).requeue
  if (!answer.allowed) throw outboxRefusal(answer)

  const requeued = await requeueDead(tx, {
    eventId: event.eventId,
    actor: { type: 'operator', id: viewer.id },
    requestId: input.requestId,
    note: input.note,
    trigger: 'api',
  })
  // The row is locked and was dead, so this cannot be false
  if (!requeued) throw new Error(`Event ${event.eventId} was not requeued`)

  const fresh = eventOr404(await findEvent(tx, event.eventId, viewer.id))
  return eventView(tx, { event: fresh, viewer, auth: input.auth })
}
