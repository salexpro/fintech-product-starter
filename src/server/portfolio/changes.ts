import 'server-only'

import { and, eq, inArray, sql, type SQLWrapper } from 'drizzle-orm'

import { customerAccountCode } from '~domain/ledger/accounts'
import type { AssetCode } from '~domain/money/assets'
import { OWNED_BUCKETS, type OwnedChange } from '~domain/portfolio'
import type { Executor } from '~server/db/client'
import {
  conversions,
  ledgerAccounts,
  ledgerEntries,
  ledgerJournals,
  orderFills,
  orders,
  transfers,
} from '~server/db/schema'

/** Every reference is a UUID, and one that is not has no record to join. */
const recordId = sql`case when ${ledgerJournals.reference} ~ '^[0-9a-f-]{36}$'
  then ${ledgerJournals.reference}::uuid end`

/**
 * When a journal happened: the date of the record behind it, on the
 * app's clock. The journal's own time is the database's. The two are the
 * same moment for a live request, and not for a history that was written
 * at once, as the demo's is. The bank's side has its dates from the same
 * records (src/server/reconciliation/movements.ts).
 *
 * A conversion has one date for all of its journals, so its dollars and
 * its ACUSD change places at one moment and the total does not dip.
 *
 * A transfer that ended without a settlement has one in the ledger only
 * when a lost run left it in TigerBeetle, and it is undone. Both have the
 * date of the end, so that money that never left does not leave the chart.
 *
 * It is in whole milliseconds, like every time the app compares it with.
 * And other clocks do not break the order of things. A fill is not before
 * its order, or shares would be paid for with dollars that had not come in
 * yet. And nothing is after `now`: what the balance has, has happened.
 */
const happenedAt = (now: Date) => sql`least(
  date_trunc('milliseconds', coalesce(
    greatest(${orderFills.executedAt}, ${orders.createdAt}),
    case when ${ledgerJournals.kind} like '%.reverted' then ${transfers.completedAt}
         when ${ledgerJournals.kind} like '%.settled'
           then coalesce(${transfers.settledAt}, ${transfers.completedAt})
         else ${transfers.createdAt} end,
    ${conversions.confirmedAt}, ${conversions.pollingSince}, ${conversions.createdAt},
    ${ledgerJournals.postedAt})),
  ${now.toISOString()}::timestamptz)`

const netAmount = sql`sum(case ${ledgerEntries.direction}
  when 'credit' then ${ledgerEntries.amount} else -${ledgerEntries.amount} end)`

/** What the entries of a customer say about a stretch of time up to now. */
export interface OwnedChanges {
  /** What changed after its start, oldest first. */
  changes: OwnedChange[]
  /**
   * The first change of all, when it is one of these. Null when the
   * customer had something before, or never had anything.
   */
  since: Date | null
  /**
   * What all entries come to, by asset, also those before the start. An
   * asset is here once it was owned. Empty for who never had anything.
   */
  recorded: Map<AssetCode, bigint>
}

/**
 * What changed in what a customer owns after `after`, from the entries of
 * the ledger, oldest first. A move between two buckets that both count,
 * such as an amount set aside, changes nothing and is not here.
 *
 * It reads the entries of one customer, by the index on the account, and
 * finds each record by its primary key. They are in Postgres with either
 * ledger store. With TigerBeetle the balance can be ahead of them: compare
 * it with `recorded` (notRecordedYet).
 */
export async function ownedChangesAfter(
  db: Executor,
  customerId: string,
  { after, now }: { after: Date; now: Date }
): Promise<OwnedChanges> {
  const every = db
    .select({
      record: sql<string>`${ledgerJournals.reference}`.as('record'),
      at: sql<Date>`${happenedAt(now)}`
        .mapWith(ledgerJournals.postedAt)
        .as('happened_at'),
      asset: ledgerEntries.asset,
      // Only a trade and a conversion turn one thing they have into another.
      // Whatever else moves came from outside or went there, a kind that is
      // new here too, and is not said to be what the prices did
      isExternal: sql<boolean>`not (${ledgerJournals.kind} like 'trade.%'
          or ${ledgerJournals.kind} like 'conversion.%')`.as('is_external'),
      amount: sql<bigint>`${netAmount}`
        .mapWith(ledgerEntries.amount)
        .as('net_amount'),
    })
    .from(ledgerEntries)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .innerJoin(ledgerJournals, eq(ledgerJournals.id, ledgerEntries.journalId))
    .leftJoin(transfers, sql`${transfers.id} = ${recordId}`)
    .leftJoin(orderFills, sql`${orderFills.id} = ${recordId}`)
    .leftJoin(orders, eq(orders.id, orderFills.orderId))
    .leftJoin(conversions, sql`${conversions.id} = ${recordId}`)
    .where(
      and(
        eq(ledgerAccounts.code, customerAccountCode(customerId)),
        inArray(ledgerEntries.bucket, [...OWNED_BUCKETS])
      )
    )
    // What a record did at one moment is one change. A move and its undo
    // at the same moment are none
    .groupBy(
      sql`record`,
      sql`happened_at`,
      ledgerEntries.asset,
      sql`is_external`
    )
    .having(sql`${netAmount} <> 0`)
    .as('every_change')

  // Those up to the start as one row for each asset, without a date
  const inside = <T>(column: SQLWrapper) =>
    sql<T | null>`case when ${every.at} > ${after.toISOString()}::timestamptz
      then ${column} end`
  const rows = await db
    .select({
      record: inside<string>(every.record).as('inside_record'),
      at: inside<Date>(every.at)
        .mapWith(ledgerJournals.postedAt)
        .as('inside_at'),
      asset: every.asset,
      isExternal: inside<boolean>(every.isExternal).as('inside_external'),
      amount: sql<bigint>`sum(${every.amount})`.mapWith(ledgerEntries.amount),
    })
    .from(every)
    .groupBy(
      sql`inside_record`,
      sql`inside_at`,
      every.asset,
      sql`inside_external`
    )
    .orderBy(sql`inside_at nulls first`)

  const changes: OwnedChange[] = []
  const recorded = new Map<AssetCode, bigint>()
  for (const { at, amount, isExternal, ...row } of rows) {
    const asset = row.asset as AssetCode
    recorded.set(asset, (recorded.get(asset) ?? 0n) + amount)
    if (at !== null) {
      changes.push({ at, asset, amount, isExternal: isExternal === true })
    }
  }
  const isNew = changes.length > 0 && changes.length === rows.length
  return { changes, since: isNew ? changes[0].at : null, recorded }
}
