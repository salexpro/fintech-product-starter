import 'server-only'

import { and, desc, eq, inArray } from 'drizzle-orm'

import type { Executor } from '~server/db/client'
import { nameStartsWith } from '~server/db/name-search'
import { kybApplications, kybSendings } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'

import type { Customer } from './customers'

/** The approved legal names of these businesses, by customer id. */
export async function businessNamesOf(
  db: Executor,
  customerIds: readonly string[]
): Promise<Map<string, string | null>> {
  if (customerIds.length === 0) return new Map()
  const { customerId, createdAt } = kybApplications
  const approved = await db
    .selectDistinctOn([customerId], { customerId, name: kybSendings.legalName })
    .from(kybApplications)
    .innerJoin(
      kybSendings,
      and(
        eq(kybSendings.applicationId, kybApplications.id),
        eq(kybSendings.submission, kybApplications.submissions)
      )
    )
    .where(
      and(
        inArray(customerId, [...customerIds]),
        eq(kybApplications.state, 'approved')
      )
    )
    .orderBy(customerId, desc(createdAt))
  return new Map(approved.map((row) => [row.customerId, row.name]))
}

/** The legal name of a business as it was approved, or null. */
export async function businessNameOf(
  db: Executor,
  customer: Pick<Customer, 'id' | 'kind'>
): Promise<string | null> {
  if (customer.kind !== 'business') return null
  return (await businessNamesOf(db, [customer.id])).get(customer.id) ?? null
}

/**
 * The name a customer goes by toward others: the approved legal name of
 * a business, or the name a person signed in with. Null when there is
 * none, as for a business that is not verified. Read it when it is
 * needed, and keep it out of the audit log, the outbox and the logs.
 */
export async function legalNameOf(
  db: Executor,
  customer: Pick<Customer, 'id' | 'kind' | 'userId'>
): Promise<string | null> {
  if (customer.kind === 'business') return businessNameOf(db, customer)
  const { users } = getRouteRuntime().auth
  const [user] = await users.findMany(db, [customer.userId])
  return user?.name ?? null
}

/**
 * The businesses whose approved legal name has a part that starts with each
 * of these words, by customer id. For the search of the ops console.
 */
export async function businessesNamed(
  db: Executor,
  words: readonly string[],
  limit: number
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ customerId: kybApplications.customerId })
    .from(kybSendings)
    .innerJoin(
      kybApplications,
      and(
        eq(kybApplications.id, kybSendings.applicationId),
        eq(kybApplications.submissions, kybSendings.submission)
      )
    )
    .where(
      and(
        eq(kybApplications.state, 'approved'),
        nameStartsWith(kybSendings.legalName, words)
      )
    )
    .limit(limit)
  return rows.map((row) => row.customerId)
}
