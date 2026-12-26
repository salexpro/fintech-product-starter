import 'server-only'

import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import { outboxEvents } from '~server/db/schema'

/**
 * The condition "this record has no unfinished outbox event", for the
 * WHERE of a sweeper. Every sweeper uses it when it picks its rows:
 *
 *   .where(and(
 *     eq(applications.status, 'submitted'),
 *     lte(applications.nextAttemptAt, context.now),
 *     noUnfinishedEvent('kyc_application', applications.id),
 *   ))
 *
 * Why. The outbox handles the events of one record in order, so while
 * one of them is pending, retrying or dead, every later one waits
 * behind it. A sweeper that went on appending would queue a new event
 * on every run, for nothing: hundreds a day for one record whose poll
 * went dead, each of which every drain has to step over. With this
 * condition the record is left alone until its event is done, and
 * picked up again on the next run after that.
 *
 * `aggregateType` is the aggregate type the flow appends its events
 * under, and `idColumn` the column that holds the aggregate id. It is
 * compared as text, the way the outbox stores it, so a uuid column
 * works as it is. The question is answered from the partial index
 * `outbox_events_unfinished_idx`.
 *
 * For a row the flow must not leave waiting forever, such as one past
 * the deadline the flow promises, `not(noUnfinishedEvent(...))` finds
 * those that are held back. Count them in the sweeper's `stuck` and
 * leave them for a person (see the Sweeper interface).
 */
export function noUnfinishedEvent(
  aggregateType: string,
  idColumn: AnyPgColumn
): SQL {
  return sql`not exists (
    select 1 from ${outboxEvents}
     where ${outboxEvents.aggregateType} = ${aggregateType}
       and ${outboxEvents.aggregateId} = ${idColumn}::text
       and ${outboxEvents.status} <> 'done'
  )`
}

/**
 * The condition "this record has a dead outbox event": one that used its
 * last try. Nothing moves the record on until a person requeues the event.
 */
export function hasDeadEvent(
  aggregateType: string,
  idColumn: AnyPgColumn
): SQL {
  return sql`exists (
    select 1 from ${outboxEvents}
     where ${outboxEvents.aggregateType} = ${aggregateType}
       and ${outboxEvents.aggregateId} = ${idColumn}::text
       and ${outboxEvents.status} = 'dead'
  )`
}
