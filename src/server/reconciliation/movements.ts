import 'server-only'

import { and, eq, sql, type SQL } from 'drizzle-orm'

import { PLATFORM_ACCOUNTS } from '~domain/ledger/accounts'
import type { BankDirection } from '~domain/reconciliation/statement'
import type { Executor } from '~server/db/client'
import {
  customers,
  ledgerAccounts,
  ledgerEntries,
  ledgerJournals,
  orderFills,
  orders,
  transfers,
} from '~server/db/schema'

/**
 * Every movement of cash the ledger booked at the bank: the entries on
 * `plat:bank`, dollars, `available`. A journal has at most one, so a
 * movement is a journal. `pending` is not cash and is not here.
 *
 * `at` is the date of the record behind the journal, on the app's
 * clock: when the transfer settled, when it was returned, when the
 * order was filled. The journal's own time is the database's, and in
 * the demo world every journal has the time of the reset. It is used
 * only for a journal with no such record, as `pnpm persona:fund` posts.
 *
 * `customerId` is whose money it is, by the record or else by the
 * customer account in the same journal.
 *
 * A subquery: join it, or select from it. Drizzle writes its columns
 * without the subquery's name, so each has a name no table has, or a
 * condition inside another subquery would compare a table with itself.
 */
export function bankMovements(db: Executor, where?: SQL) {
  const at = sql`coalesce(
    ${orderFills.executedAt},
    case when ${ledgerJournals.kind} like '%.reverted'
         then ${transfers.completedAt} else ${transfers.settledAt} end,
    ${ledgerJournals.postedAt})`
  const ofAccount = sql`(
    select ${customers.id} from ${customers}
      join ${ledgerAccounts} as ca on ca.code = 'cust:' || ${customers.id}::text
      join ${ledgerEntries} as ce on ce.account_id = ca.id
     where ce.journal_id = ${ledgerJournals.id} limit 1)`
  return db
    .select({
      journalId: sql<string>`${ledgerJournals.id}`.as('m_journal_id'),
      kind: sql<string>`${ledgerJournals.kind}`.as('m_kind'),
      reference: sql<string>`${ledgerJournals.reference}`.as('m_reference'),
      direction:
        sql<BankDirection>`case ${ledgerEntries.direction} when 'debit' then 'in' else 'out' end`.as(
          'm_direction'
        ),
      amount: sql<bigint>`${ledgerEntries.amount}`
        .mapWith(ledgerEntries.amount)
        .as('m_amount'),
      /** Above zero into the bank, below zero out of it. */
      signed:
        sql<bigint>`case ${ledgerEntries.direction} when 'debit' then ${ledgerEntries.amount} else -${ledgerEntries.amount} end`
          .mapWith(ledgerEntries.amount)
          .as('m_signed'),
      at: sql<Date>`${at}`.mapWith(ledgerJournals.postedAt).as('m_at'),
      /** When the row was written, on the database's clock. */
      postedAt: sql<Date>`${ledgerJournals.postedAt}`
        .mapWith(ledgerJournals.postedAt)
        .as('m_posted_at'),
      transferId: sql<string | null>`${transfers.id}`.as('m_transfer_id'),
      orderId: sql<string | null>`${orders.id}`.as('m_order_id'),
      customerId: sql<
        string | null
      >`coalesce(${transfers.customerId}, ${orders.customerId}, ${ofAccount})`.as(
        'm_customer_id'
      ),
    })
    .from(ledgerEntries)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .innerJoin(ledgerJournals, eq(ledgerJournals.id, ledgerEntries.journalId))
    .leftJoin(
      transfers,
      sql`${transfers.id}::text = ${ledgerJournals.reference}`
    )
    .leftJoin(
      orderFills,
      sql`${orderFills.id}::text = ${ledgerJournals.reference}`
    )
    .leftJoin(orders, eq(orders.id, orderFills.orderId))
    .where(
      and(
        eq(ledgerAccounts.code, PLATFORM_ACCOUNTS.bank.code),
        eq(ledgerEntries.asset, 'USD'),
        eq(ledgerEntries.bucket, 'available'),
        where
      )
    )
    .as('bank_movements')
}

export type BankMovement = Awaited<
  ReturnType<typeof bankMovementsWhere>
>[number]

/** The movements that fit a condition on the ledger's own columns. */
export function bankMovementsWhere(db: Executor, where?: SQL) {
  return db.select().from(bankMovements(db, where))
}
