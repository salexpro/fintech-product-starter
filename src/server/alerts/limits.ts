import 'server-only'

import { gt, lte, or, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import { CLOCK_ROOM_MS } from '~domain/alerts/timings'
import type { Tx } from '~server/db/client'

/** The longest any read of the watch may take. */
const STATEMENT_MS = 10_000

/**
 * How long a transaction of the watch may stand still. A function that is
 * frozen in the middle of one would keep its locks for as long as the
 * connection lives, and every other run would pass by, thinking that
 * somebody is looking. A message to a chat takes five seconds at most.
 */
const IDLE_MS = 15_000

/**
 * Whether the time in a column has come. One that is further ahead than the
 * longest wait was written by a run whose clock was wrong. It counts as come,
 * or the watch would stand still until then and nobody would know.
 */
export const hasCome = (
  column: AnyPgColumn,
  now: Date,
  longestWaitMs: number
): SQL => or(lte(column, now), isAhead(column, now, longestWaitMs))!

/** Whether the time in a column is further ahead than a clock can be right. */
export const isAhead = (
  column: AnyPgColumn,
  now: Date,
  longestWaitMs = 0
): SQL => gt(column, new Date(+now + longestWaitMs + CLOCK_ROOM_MS))

/**
 * Gives this transaction its limits. They end with it. In a transaction that
 * is part of a larger one they end with that one, so whoever holds it has to
 * set its own again.
 */
export const limitTx = (
  tx: Tx,
  statementMs: number = STATEMENT_MS,
  idleMs: number = IDLE_MS
) =>
  tx.execute(sql`
    SELECT set_config('statement_timeout', ${String(statementMs)}, true),
           set_config('idle_in_transaction_session_timeout', ${String(idleMs)}, true)
  `)
