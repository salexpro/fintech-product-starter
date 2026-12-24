import 'server-only'

import { and, eq, lt, or } from 'drizzle-orm'

import type { Executor, Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import { conversions } from '~server/db/schema'

export type Conversion = typeof conversions.$inferSelect

/** The conversion with this id, locked until the transaction ends. */
export async function lockConversion(
  tx: Tx,
  conversionId: string
): Promise<Conversion | null> {
  const [row] = await tx
    .select()
    .from(conversions)
    .where(eq(conversions.id, conversionId))
    .for('update')
  return row ?? null
}

/**
 * Whether a conversion failed. The create route asks it on a replay,
 * so an old "requested" is never sent again for one that has failed.
 */
export async function isConversionClosed(
  db: Executor,
  conversionId: string
): Promise<boolean> {
  const [row] = await db
    .select({ state: conversions.state })
    .from(conversions)
    .where(eq(conversions.id, conversionId))
  return row?.state === 'failed'
}

/** The conversion with this id if it belongs to the customer, or null. */
export async function findCustomerConversion(
  db: Executor,
  customerId: string,
  conversionId: string
): Promise<Conversion | null> {
  const [row] = await db
    .select()
    .from(conversions)
    .where(
      and(
        eq(conversions.id, conversionId),
        eq(conversions.customerId, customerId)
      )
    )
  return row ?? null
}

export interface ConversionCursor {
  createdAt: Date
  id: string
}

/**
 * A page of a customer's conversions, newest first, paged by key.
 * requestConversion writes `created_at` from the app's clock, to the
 * millisecond, so the key compares exactly.
 */
export async function listCustomerConversions(
  db: Executor,
  input: { customerId: string; after?: ConversionCursor | null; limit: number }
): Promise<{ conversions: Conversion[]; next: ConversionCursor | null }> {
  const { after } = input
  const rows = await db
    .select()
    .from(conversions)
    .where(
      and(
        eq(conversions.customerId, input.customerId),
        after
          ? or(
              lt(conversions.createdAt, after.createdAt),
              and(
                eq(conversions.createdAt, after.createdAt),
                lt(conversions.id, after.id)
              )
            )
          : undefined
      )
    )
    .orderBy(...newestFirst(conversions.createdAt, conversions.id))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    conversions: page,
    next:
      rows.length > input.limit && last
        ? { createdAt: last.createdAt, id: last.id }
        : null,
  }
}
