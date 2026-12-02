import 'server-only'

import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import {
  auditLog,
  conversions,
  customers,
  kycApplications,
  ledgerAccounts,
  ledgerEntries,
  ledgerJournals,
  orders,
  outboxEvents,
  screeningHolds,
  transfers,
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
 * A record is the person's own when it belongs to the customer record
 * of their user: the customer record itself, its transfers, orders,
 * conversions, identity applications, screening holds and withdrawal
 * addresses, its ledger account, and every journal with an entry on
 * that account.
 */

/**
 * The condition "this record's customer is not the person asking", for
 * a query on a table with a customer id: holds, transfers, orders and
 * conversions, in their lists and in their counts on the home. The
 * identity review queue does the same through its join on the customer
 * (src/server/onboarding/review.ts).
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

/**
 * The condition "the record this type and text id name belongs to the
 * customer", for a table that names a record that way, as the audit log
 * does with its entity and the outbox with its aggregate. The types are
 * the audit log's (AUDIT_ENTITY_TYPES), which the outbox's aggregates
 * share. A type that belongs to no customer, such as a switch, never
 * matches.
 */
function recordOfCustomer(
  customerId: SQL,
  type: AnyPgColumn,
  id: AnyPgColumn
): SQL {
  const ofCustomer = (
    table: { id: AnyPgColumn },
    customerColumn: AnyPgColumn
  ) =>
    sql`${id} in (select ${table.id}::text from ${table} where ${customerColumn} = ${customerId})`
  const accountCode = sql`'cust:' || ${customerId}::text`
  return sql`(
       (${type} = 'customer' and ${id} = ${customerId}::text)
    or (${type} = 'transfer' and ${ofCustomer(transfers, transfers.customerId)})
    or (${type} = 'order' and ${ofCustomer(orders, orders.customerId)})
    or (${type} = 'conversion' and ${ofCustomer(conversions, conversions.customerId)})
    or (${type} = 'kyc_application' and ${ofCustomer(kycApplications, kycApplications.customerId)})
    or (${type} = 'screening_hold' and ${ofCustomer(screeningHolds, screeningHolds.customerId)})
    or (${type} = 'withdrawal_destination' and ${ofCustomer(withdrawalDestinations, withdrawalDestinations.customerId)})
    or (${type} = 'ledger_account' and ${id} in (
          select ${ledgerAccounts.id}::text from ${ledgerAccounts}
           where ${ledgerAccounts.code} = ${accountCode}))
    or (${type} = 'ledger_journal' and ${id} in (
          select ${ledgerEntries.journalId}::text from ${ledgerEntries}
            join ${ledgerAccounts} on ${ledgerAccounts.id} = ${ledgerEntries.accountId}
           where ${ledgerAccounts.code} = ${accountCode}))
  )`
}

/** "The person asking is a customer, and `about` holds for their record." */
const viewerCustomerWhere = (viewerId: string, about: SQL) =>
  sql`not exists (
    select 1 from ${customers}
     where ${customers.userId} = ${viewerId}
       and ${about}
  )`

/**
 * The condition "this outbox event is not about a record of the person
 * asking", by the record its aggregate names: the events of their own
 * transfers, orders, conversions, identity applications and holds.
 */
export function eventNotAboutViewer(viewerId: string): SQL {
  return viewerCustomerWhere(
    viewerId,
    recordOfCustomer(
      sql`${customers.id}`,
      outboxEvents.aggregateType,
      outboxEvents.aggregateId
    )
  )
}

/**
 * The condition "this audit row is not about a record of the person
 * asking". A row is about one when its entity is one of their records,
 * when its entity is an outbox event of one of their records, or when
 * the row stores their customer id (`customerId` in its before or
 * after). It is read when the log is read, so rows written before it
 * existed are left out too.
 */
export function auditRowNotAboutViewer(viewerId: string): SQL {
  const customerId = sql`${customers.id}`
  return viewerCustomerWhere(
    viewerId,
    sql`(
         ${recordOfCustomer(customerId, auditLog.entityType, auditLog.entityId)}
      or (${auditLog.entityType} = 'outbox_event' and ${auditLog.entityId} in (
            select ${outboxEvents.eventId}::text from ${outboxEvents}
             where ${recordOfCustomer(customerId, outboxEvents.aggregateType, outboxEvents.aggregateId)}))
      or ${auditLog.before} ->> 'customerId' = ${customerId}::text
      or ${auditLog.after} ->> 'customerId' = ${customerId}::text
    )`
  )
}

/**
 * The condition "this journal has no entry on the ledger account of the
 * person asking", for a query on ledger_journals.
 */
export function journalNotAboutViewer(viewerId: string): SQL {
  return viewerCustomerWhere(
    viewerId,
    sql`exists (
      select 1 from ${ledgerEntries}
        join ${ledgerAccounts} on ${ledgerAccounts.id} = ${ledgerEntries.accountId}
       where ${ledgerEntries.journalId} = ${ledgerJournals.id}
         and ${ledgerAccounts.code} = 'cust:' || ${customers.id}::text
    )`
  )
}
