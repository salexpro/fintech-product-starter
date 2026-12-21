import 'server-only'

import { and, desc, eq } from 'drizzle-orm'

import type { Executor } from '~server/db/client'
import { kybApplications, kybSendings } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'

import type { Customer } from './customers'

/** The legal name of a business as it was approved, or null. */
export async function businessNameOf(
  db: Executor,
  customer: Pick<Customer, 'id' | 'kind'>
): Promise<string | null> {
  if (customer.kind !== 'business') return null
  const [approved] = await db
    .select({ name: kybSendings.legalName })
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
        eq(kybApplications.customerId, customer.id),
        eq(kybApplications.state, 'approved')
      )
    )
    .orderBy(desc(kybApplications.createdAt))
    .limit(1)
  return approved?.name ?? null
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
