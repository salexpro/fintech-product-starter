import 'server-only'

import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import {
  approvalRequests,
  auditLog,
  conversions,
  customers,
  externalStatementLines,
  integrationEvents,
  kybApplications,
  kycApplications,
  ledgerAccounts,
  ledgerEntries,
  ledgerJournals,
  orderFills,
  orders,
  outboxEvents,
  reconBreaks,
  screeningHolds,
  transfers,
  webhookDeliveries,
  withdrawalDestinations,
} from '~server/db/schema'

/**
 * A member of staff can be a customer too. Their own records do not
 * exist to them in the ops console: not in a list, not in a count of
 * the home, not by id and not for an action, so a colleague's note
 * about their money, or a reason a customer is never told, never
 * reaches them. Each condition here leaves those records out of a
 * query, and the routes answer 404 for one, as for an id that names
 * nothing, before anything else is said about it.
 *
 * Two things are whole for everyone. What proves that two ledgers agree:
 * the sums of a day in reconciliation, and the journals that TigerBeetle and
 * Postgres differ on. And the alerts, since the same message goes to a chat
 * that all of them read. An alert says that a queue waits, and never how
 * many are in it or since when. Somebody whose own list of it is empty can
 * still tell from that that something of theirs is in there.
 *
 * A record is the person's own when it belongs to the customer record
 * of their user: the customer record itself, its transfers, orders,
 * conversions, identity and business applications, screening holds and
 * withdrawal addresses, the requests for a second person's approval
 * about them, its ledger account, every journal with an entry
 * on that account, the webhook deliveries that tell about its transfers,
 * and the bank lines and reconciliation breaks about its transfers and
 * orders.
 *
 * Each condition reads the person's customer id once, as a scalar
 * subquery that depends on nothing in the row (an InitPlan), and the
 * set of their records it compares with depends only on that id, so
 * Postgres builds the set once per statement and looks rows up in it
 * (a hashed SubPlan), never once per row. A person who is not a
 * customer has a null id and an empty set, and every condition keeps
 * every row for them.
 */

/** The customer id of the person asking, or null, read once a statement. */
const customerIdOf = (viewerId: string): SQL =>
  sql`(select ${customers.id} from ${customers} where ${customers.userId} = ${viewerId})`

/** "Not this", where an unknown, null for a person who is not a customer, keeps the row. */
const keepUnless = (about: SQL): SQL => sql`not coalesce(${about}, false)`

/** Every UUID is in this shape. An audit row of an outbox event names one. */
const UUID_PATTERN =
  '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'

/**
 * The condition "this record's customer is not the person asking", for
 * a query on a table with a customer id: holds, transfers, orders and
 * conversions, in their lists and in their counts on the home, and in
 * the lookups by id that make a record's page and its action answer 404
 * (findHoldFor, findOpsTransfer, findOpsOrder and findOpsConversion). A
 * hold's decision, a resolve, a cancel at the broker and a poll again
 * compare the record's customer with the person under the row's lock
 * first, for the same 404. The identity review queue and its
 * application by id do the same through their join on the customer, and
 * its decision under the lock (src/server/onboarding/review.ts).
 *
 * A row is left out only when its customer id equals the person's, so
 * a row with no customer id is kept for everyone, as every condition
 * here keeps a row it cannot tie to them.
 */
export function notOwnedBy(
  viewerId: string,
  customerIdColumn: AnyPgColumn
): SQL {
  return keepUnless(sql`${customerIdColumn} = ${customerIdOf(viewerId)}`)
}

/**
 * Every record of the customer, as pairs of a type and a text id, for a
 * table that names a record that way, as the audit log does with its
 * entity and the outbox with its aggregate. The types are the audit
 * log's (AUDIT_ENTITY_TYPES), which the outbox's aggregates share. A
 * type that belongs to no customer, such as a switch, is never in it.
 * It depends only on `customerId`, a value the statement reads once
 * (customerIdOf), so Postgres builds it once and looks pairs up in it.
 */
function recordsOfCustomer(customerId: SQL): SQL {
  const ofCustomer = (
    type: string,
    table: { id: AnyPgColumn },
    customerColumn: AnyPgColumn
  ) =>
    sql`select ${sql.raw(`'${type}'`)}::text, ${table.id}::text from ${table} where ${customerColumn} = ${customerId}`
  const accountCode = sql`'cust:' || ${customerId}::text`
  return sql`(
              select 'customer'::text, ${customerId}::text where ${customerId} is not null
    union all ${ofCustomer('transfer', transfers, transfers.customerId)}
    union all ${ofCustomer('order', orders, orders.customerId)}
    union all ${ofCustomer('conversion', conversions, conversions.customerId)}
    union all ${ofCustomer('kyc_application', kycApplications, kycApplications.customerId)}
    union all ${ofCustomer('kyb_application', kybApplications, kybApplications.customerId)}
    union all ${ofCustomer('screening_hold', screeningHolds, screeningHolds.customerId)}
    union all ${ofCustomer('withdrawal_destination', withdrawalDestinations, withdrawalDestinations.customerId)}
    union all ${ofCustomer('recon_break', reconBreaks, reconBreaks.customerId)}
    union all ${ofCustomer('approval_request', approvalRequests, approvalRequests.customerId)}
    union all ${ofCustomer('announcement', transfers, transfers.customerId)}
    union all select 'webhook_delivery'::text, ${webhookDeliveries.id}::text
                from ${webhookDeliveries}
                join ${integrationEvents} on ${integrationEvents.id} = ${webhookDeliveries.eventId}
               where ${integrationEvents.customerId} = ${customerId}
    union all select 'ledger_account'::text, ${ledgerAccounts.id}::text
                from ${ledgerAccounts}
               where ${ledgerAccounts.code} = ${accountCode}
    union all select 'ledger_journal'::text, ${ledgerEntries.journalId}::text
                from ${ledgerEntries}
                join ${ledgerAccounts} on ${ledgerAccounts.id} = ${ledgerEntries.accountId}
               where ${ledgerAccounts.code} = ${accountCode}
  )`
}

/**
 * The condition "this outbox event is not about a record of the person
 * asking", by the record its aggregate names: the events of their own
 * transfers, orders, conversions, identity applications and holds, and
 * the announcements and webhook deliveries about their transfers.
 */
export function eventNotAboutViewer(viewerId: string): SQL {
  return keepUnless(
    sql`(${outboxEvents.aggregateType}, ${outboxEvents.aggregateId}) in ${recordsOfCustomer(customerIdOf(viewerId))}`
  )
}

/**
 * The condition "this audit row is not about a record of the person
 * asking". A row is about one when its entity is one of their records,
 * when its entity is an outbox event of one of their records, or when
 * the row stores their customer id (`customerId` in its before or
 * after). It is read when the log is read, so rows written before it
 * existed are left out too. The outbox event of a row is looked up by
 * its `event_id`, through that column's unique index, only for a row
 * about an outbox event, and its record is then found in the same set
 * as the row's own: the outbox is never scanned whole.
 */
export function auditRowNotAboutViewer(viewerId: string): SQL {
  const customerId = customerIdOf(viewerId)
  const records = recordsOfCustomer(customerId)
  return keepUnless(sql`(
       (${auditLog.entityType}, ${auditLog.entityId}) in ${records}
    or (case
          when ${auditLog.entityType} = 'outbox_event'
           and ${auditLog.entityId} ~ ${UUID_PATTERN}
          then (
            (select ${outboxEvents.aggregateType} from ${outboxEvents}
              where ${outboxEvents.eventId} = ${auditLog.entityId}::uuid),
            (select ${outboxEvents.aggregateId} from ${outboxEvents}
              where ${outboxEvents.eventId} = ${auditLog.entityId}::uuid)
          ) in ${records}
          else false
        end)
    or ${auditLog.before} ->> 'customerId' = ${customerId}::text
    or ${auditLog.after} ->> 'customerId' = ${customerId}::text
  )`)
}

/**
 * The condition "this journal has no entry on the ledger account of the
 * person asking", for a query on ledger_journals.
 */
export function journalNotAboutViewer(viewerId: string): SQL {
  return keepUnless(sql`${ledgerJournals.id} in (
    select ${ledgerEntries.journalId} from ${ledgerEntries}
      join ${ledgerAccounts} on ${ledgerAccounts.id} = ${ledgerEntries.accountId}
     where ${ledgerAccounts.code} = 'cust:' || ${customerIdOf(viewerId)}::text
  )`)
}

/**
 * The condition "this bank line is not about the person asking", for a
 * query on external_statement_lines: no reference on it names a
 * transfer, an order or a fill of theirs. A line with no reference
 * cannot be tied to anybody, and is kept.
 */
export function bankLineNotAboutViewer(viewerId: string): SQL {
  const customerId = customerIdOf(viewerId)
  return keepUnless(sql`(
       coalesce(${externalStatementLines.providerReference} in (
         select ${transfers.providerReference} from ${transfers}
          where ${transfers.customerId} = ${customerId} and ${transfers.providerReference} is not null
         union all
         select ${orderFills.providerFillId} from ${orderFills}
           join ${orders} on ${orders.id} = ${orderFills.orderId}
          where ${orders.customerId} = ${customerId}
       ), false)
    or coalesce(${externalStatementLines.ourReference} in (
         select ${transfers.id}::text from ${transfers} where ${transfers.customerId} = ${customerId}
         union all
         select ${orders.id}::text from ${orders} where ${orders.customerId} = ${customerId}
       ), false)
  )`)
}
