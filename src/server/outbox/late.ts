import 'server-only'

import {
  and,
  asc,
  eq,
  lt,
  lte,
  ne,
  notExists,
  notInArray,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type { Executor } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'

import { laneOf, outboxHandlers } from './handlers'

const earlier = alias(outboxEvents, 'earlier')

/**
 * Since when the oldest event waits that should be done by now, or null for
 * none. For the watch (src/server/alerts). It leaves out the webhooks: they
 * wait for the servers of others, and no money does.
 */
export async function oldestDueAt(
  db: Executor,
  pausedTypes: readonly string[]
): Promise<Date | null> {
  const webhooks = outboxHandlers
    .types()
    .filter((type) => laneOf(outboxHandlers, type) === 'deliveries')
  const others = [...webhooks, ...pausedTypes]
  const times = [await oldestPending(db, others), await oldestClaim(db, others)]
  const known = times.filter((at) => at !== null).map(Number)
  return known.length > 0 ? new Date(Math.min(...known)) : null
}

/**
 * Since when the oldest one is claimed that is not done. A worker that died is
 * found out in minutes, and the event is taken again (drain.ts). One that
 * stands still and keeps its connection holds the event, and all the later
 * ones of the record.
 */
async function oldestClaim(
  db: Executor,
  others: readonly string[]
): Promise<Date | null> {
  const [oldest] = await db
    .select({ at: outboxEvents.claimedAt })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.status, 'processing'),
        notInArray(outboxEvents.type, [...others])
      )
    )
    .orderBy(asc(outboxEvents.claimedAt))
    .limit(1)
  return oldest?.at ?? null
}

/**
 * Since when the oldest one is due that a drain could take. As a drain claims
 * them, it is the first unfinished one of its record. Unlike a drain it also
 * counts a type that no handler takes, which would wait there for good.
 */
async function oldestPending(
  db: Executor,
  others: readonly string[]
): Promise<Date | null> {
  const [oldest] = await db
    .select({ at: outboxEvents.nextAttemptAt })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.status, 'pending'),
        lte(outboxEvents.nextAttemptAt, sql`now()`),
        notInArray(outboxEvents.type, [...others]),
        notExists(
          db
            .select({ one: sql`1` })
            .from(earlier)
            .where(
              and(
                eq(earlier.aggregateType, outboxEvents.aggregateType),
                eq(earlier.aggregateId, outboxEvents.aggregateId),
                lt(earlier.id, outboxEvents.id),
                ne(earlier.status, 'done')
              )
            )
        )
      )
    )
    .orderBy(asc(outboxEvents.nextAttemptAt), asc(outboxEvents.id))
    .limit(1)
  return oldest?.at ?? null
}
