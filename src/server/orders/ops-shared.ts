import 'server-only'

import { and, asc, eq, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core'
import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Executor } from '~server/db/client'
import { customers, outboxEvents } from '~server/db/schema'
import type { opsRecordEventSchema } from '~server/http/contracts/ops-orders'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { ApiProblem } from '~server/http/problem'
import { noUnfinishedEvent } from '~server/work/unfinished'

/**
 * What the ops screens of orders and conversions share: who is asking,
 * the customer of a record, the outbox events of a record, the paging
 * of a list and the 404 of a record. Each area adds its own reads and
 * its action next to this file.
 */

/** The person asking, as a gate needs them. */
export interface OpsViewer {
  id: string
  permissions: readonly Permission[]
}

export type OpsRecordEvent = z.input<typeof opsRecordEventSchema>

/** The permission that reads a record's journals. */
export const POSTINGS_PERMISSION = 'ops:ledger:read' satisfies Permission

/** The permission that reads a record's outbox events. */
export const EVENTS_PERMISSION = 'ops:outbox:read' satisfies Permission

/** The page size of the ops lists of orders and conversions. */
export const OPS_PAGE_SIZE = 25

/**
 * The outbox events of one record, oldest first, without their payload
 * or their last error. A payload is the flow's own, and an error can
 * hold what a provider answered: the outbox screen is where a person
 * reads those, with the permission for it.
 */
export async function recordEventsOf(
  db: Executor,
  aggregateType: string,
  aggregateId: string
): Promise<OpsRecordEvent[]> {
  const rows = await db
    .select({
      eventId: outboxEvents.eventId,
      type: outboxEvents.type,
      status: outboxEvents.status,
      attempts: outboxEvents.attempts,
      nextAttemptAt: outboxEvents.nextAttemptAt,
      createdAt: outboxEvents.createdAt,
      processedAt: outboxEvents.processedAt,
    })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, aggregateType),
        eq(outboxEvents.aggregateId, aggregateId)
      )
    )
    .orderBy(asc(outboxEvents.id))
  return rows.map((row) => ({
    ...row,
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    processedAt: row.processedAt?.toISOString() ?? null,
  }))
}

/**
 * The condition "this record has a dead outbox event", for a query on
 * the record's table. The same as the conversion sweeper's.
 */
export function deadEventOf(aggregateType: string, idColumn: AnyPgColumn): SQL {
  return sql`exists (
    select 1 from ${outboxEvents}
     where ${outboxEvents.aggregateType} = ${aggregateType}
       and ${outboxEvents.aggregateId} = ${idColumn}::text
       and ${outboxEvents.status} = 'dead'
  )`
}

/** What the outbox holds for one record, as a gate needs it. */
export interface RecordEventFlags {
  /** One of its events is dead. */
  dead: boolean
  /** One of its events is not done: pending, processing or dead. */
  unfinished: boolean
}

/**
 * Whether a record has a dead outbox event, and whether it has any
 * that is not done, with the sweepers' own condition
 * (noUnfinishedEvent). Read it under the record's lock: a sweeper then
 * skips the row and appends nothing to it meanwhile.
 */
export async function eventFlagsOf(
  db: Executor,
  record: {
    table: PgTable
    idColumn: AnyPgColumn
    aggregateType: string
    id: string
  }
): Promise<RecordEventFlags> {
  const { table, idColumn, aggregateType, id } = record
  const [row] = await db
    .select({
      dead: sql<boolean>`${deadEventOf(aggregateType, idColumn)}`,
      unfinished: sql<boolean>`not ${noUnfinishedEvent(aggregateType, idColumn)}`,
    })
    .from(table)
    .where(eq(idColumn, id))
  return { dead: row?.dead ?? false, unfinished: row?.unfinished ?? false }
}

/**
 * The condition "this record's customer is not the person asking", for
 * a query on the record's table. A member of staff can be a customer
 * too. Their own orders and conversions do not exist to them in ops:
 * not in a list, not by id, and not for an action, so a colleague's
 * note about their money never reaches them.
 */
export function notOwnedBy(
  viewerId: string,
  customerIdColumn: AnyPgColumn
): SQL {
  return sql`not exists (
    select 1 from ${customers}
     where ${customers.id} = ${customerIdColumn}
       and ${customers.userId} = ${viewerId}
  )`
}

/** The customer of a record, with the user it belongs to. */
export async function customerRowOf(db: Executor, customerId: string) {
  const [customer] = await db
    .select()
    .from(customers)
    .where(eq(customers.id, customerId))
  if (!customer) {
    // A foreign key keeps the customer of every order and conversion
    throw new Error(`Customer ${customerId} of a record is missing`)
  }
  return customer
}

/** The customer of a record as the detail screens show it. */
export async function customerViewOf(
  db: Executor,
  auth: AuthAdapter,
  customer: Awaited<ReturnType<typeof customerRowOf>>
) {
  const user = await auth.users.find(db, customer.userId)
  return {
    id: customer.id,
    userId: customer.userId,
    name: user?.name ?? null,
    email: user?.email ?? null,
    status: customer.status,
  }
}

/** A record by id, or 404 in the words of its kind. */
export function recordOr404<T>(record: T | null, kind: string): T {
  if (!record) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: `There is no ${kind} with this id.`,
    })
  }
  return record
}

/** Where a page of an ops list ends: the time and id of its last row. */
export interface OpsCursor {
  at: Date
  id: string
}

/**
 * The cursor of an ops list. `list` names the list and its view, so a
 * cursor of the stuck view, which runs oldest first, is never read as
 * one of the view that runs newest first.
 */
export function encodeOpsCursor(cursor: OpsCursor, list: string): string {
  return encodeCursor(cursor, list)
}

/** The cursor in the text, or null for one this list did not write. */
export function decodeOpsCursor(text: string, list: string): OpsCursor | null {
  return decodeCursor(text, list)
}

/** The 422 for a cursor the list did not write. */
export function invalidCursor(): ApiProblem {
  return new ApiProblem({
    status: 422,
    code: API_ERROR_CODES.validation_failed,
    detail: 'The request is not valid.',
    errors: [
      {
        path: 'cursor',
        message: 'Not a cursor of this list. Start again from the first page.',
      },
    ],
  })
}

/**
 * The rows after a cursor, by time and id, in the direction of the
 * list. The times are written from the app's clock, to the
 * millisecond, so the time in a cursor names a row exactly.
 */
export function afterCursor(
  columns: { at: AnyColumn; id: AnyColumn },
  cursor: OpsCursor | null,
  oldestFirst: boolean
): SQL | undefined {
  if (!cursor) return undefined
  const after = sql`(${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
  return oldestFirst
    ? sql`(${columns.at}, ${columns.id}) > ${after}`
    : sql`(${columns.at}, ${columns.id}) < ${after}`
}
