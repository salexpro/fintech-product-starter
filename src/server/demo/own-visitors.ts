import 'server-only'

import { and, desc, eq, sql } from 'drizzle-orm'
import { headers } from 'next/headers'

import type { Executor } from '~server/db/client'
import { authUser, customers, demoJourneys } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'

import { journeyCallerOf } from './journeys'
import { isVisitorId } from './visitor'

/** A new customer the visitor started, whom they can come back to. */
export interface OwnVisitor {
  id: string
  name: string
  isBusiness: boolean
}

/**
 * The new customers this browser started, newest first. Its signed
 * journey cookie says which: createVisitor recorded each of them under
 * it. Another browser is told of none, and after a reset nobody is,
 * since the reset empties the table.
 */
export async function visitorsOf(
  db: Executor,
  request: { headers: Pick<Headers, 'get'> }
): Promise<OwnVisitor[]> {
  const journey = journeyCallerOf(request)?.journey
  if (!journey) return []
  const rows = await db
    .select({ id: authUser.id, name: authUser.name, kind: customers.kind })
    .from(demoJourneys)
    .innerJoin(customers, eq(demoJourneys.recordId, sql`${customers.id}::text`))
    .innerJoin(authUser, eq(authUser.id, customers.userId))
    .where(
      and(
        eq(demoJourneys.recordType, 'customer'),
        eq(demoJourneys.journey, journey)
      )
    )
    .orderBy(desc(demoJourneys.createdAt))
  return rows
    .filter(({ id }) => isVisitorId(id))
    .map(({ id, name, kind }) => ({
      id,
      name,
      isBusiness: kind === 'business',
    }))
}

/** The same for the demo page. None when the database does not answer. */
export async function pageVisitors(): Promise<OwnVisitor[]> {
  const request = { headers: await headers() }
  try {
    return await visitorsOf(getRouteRuntime().db, request)
  } catch {
    return []
  }
}
