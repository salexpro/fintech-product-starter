import 'server-only'

import { and, asc, count, isNull, lte, sql } from 'drizzle-orm'

import type { LedgerDifference } from '~domain/ledger/stores'
import type { Executor } from '~server/db/client'
import { ledgerDifferences, ledgerSweep } from '~server/db/schema'

import { thisPostgres } from './choice'

/**
 * What TigerBeetle and the register do not agree on, as the job that compares
 * them wrote it down (tigerbeetle/sweeper.ts), and the same for staff in
 * words. Only asked with the ledger in TigerBeetle.
 */

/**
 * The most locks of lost requests that are given back at once. More of them
 * look like a Postgres that went back to a backup.
 */
export const RELEASE_LIMIT = 5

/**
 * How long a difference may be open before it needs a person. By then a
 * request was sent again, or an event had several more tries.
 */
export const STUCK_AFTER_MS = 10 * 60_000

/** The most journals staff are shown at once, the oldest first. */
const LISTED = 100

const isOpen = isNull(ledgerDifferences.endedAt)

/**
 * Whether Postgres went back to a backup, or a standby took over, since a
 * person last said that nothing is missing in it.
 */
export async function hasGoneBack(db: Executor): Promise<boolean> {
  const [sweep] = await db
    .select({ isSame: sql<boolean>`${ledgerSweep.postgres} = ${thisPostgres}` })
    .from(ledgerSweep)
  // Null, or no row at all, is nothing to rely on
  return sweep?.isSame !== true
}

const stuckSince = (now: Date) => new Date(now.getTime() - STUCK_AFTER_MS)

/** The differences that are open for longer than they should be. */
export async function countStuckDifferences(
  db: Executor,
  now: Date
): Promise<number> {
  const [row] = await db
    .select({ stuck: count() })
    .from(ledgerDifferences)
    .where(and(isOpen, lte(ledgerDifferences.foundAt, stuckSince(now))))
  return row.stuck
}

interface Words {
  /** What happened, for somebody who has not read the code. */
  description: string
  whatToDo: string
}

const WORDS: Record<LedgerDifference, Words> = {
  only_in_postgres: {
    description:
      'Postgres has these journals and TigerBeetle does not, so the balances are as if they never happened.',
    whatToDo:
      'Have an admin turn on the emergency stop, and call an engineer. TigerBeetle lost data, or the app is connected to another one.',
  },
  different_entries: {
    description:
      'Both have these journals, but with other amounts or other accounts.',
    whatToDo:
      'Call an engineer. The app writes the same to both, so something else wrote one of them. Nothing puts this right by itself.',
  },
  only_in_tigerbeetle: {
    description:
      'TigerBeetle moved this money and Postgres has no record of it. The step that moved it was lost before it was saved.',
    whatToDo:
      'This ends once the step runs again. After ten minutes, look for a dead event of the record in the outbox and requeue it. If a member of staff took the step, make the same decision again. For a trade, the reference is that of a fill: look for the events of orders.',
  },
  orphaned_lock: {
    description:
      'A request was lost after it had locked money. The customer has less available, and nothing that says why.',
    whatToDo:
      'Nothing, for the first ten minutes: background work gives the money back. After that, call an engineer. The runbook for TigerBeetle says what can stop it.',
  },
}

const CLAIMED: Words = {
  description:
    'A request was lost after it had locked money. The money is on its way back to the customer.',
  whatToDo: WORDS.orphaned_lock.whatToDo,
}

const TOO_MANY: Words = {
  description: `${WORDS.orphaned_lock.description} There are more than ${RELEASE_LIMIT} of these at once, so none is given back.`,
  whatToDo:
    'Call an engineer. This is what a Postgres that was restored from a backup looks like, and then the money may have left already. The runbook for TigerBeetle says how to tell.',
}

const WENT_BACK: Words = {
  description: `${WORDS.orphaned_lock.description} Postgres was restored from a backup, or a standby took over, and nobody has confirmed since that nothing is missing. So this may be a request that Postgres forgot, and none is given back.`,
  whatToDo:
    'Call an engineer: the money may have left already. The runbook for TigerBeetle says how to tell, and how to give it back.',
}

export interface DifferenceGroup extends Words {
  type: LedgerDifference
  /** How many journals, those that are not listed included. */
  count: number
  journals: {
    kind: string
    reference: string
    foundAt: Date
    isStuck: boolean
  }[]
}

/** The open differences by what they are, what is worst first. */
export async function openDifferences(
  db: Executor,
  now: Date
): Promise<{ comparedAt: Date | null; groups: DifferenceGroup[] }> {
  const [sweep] = await db
    .select({ comparedAt: ledgerSweep.comparedAt })
    .from(ledgerSweep)
  const isClaimed = sql<boolean>`${ledgerDifferences.claimedAt} is not null`
  const counts = await db
    .select({ type: ledgerDifferences.type, isClaimed, count: count() })
    .from(ledgerDifferences)
    .where(isOpen)
    .groupBy(ledgerDifferences.type, isClaimed)
  const rows = await db
    .select({
      type: ledgerDifferences.type,
      isClaimed,
      kind: ledgerDifferences.kind,
      reference: ledgerDifferences.reference,
      foundAt: ledgerDifferences.foundAt,
    })
    .from(ledgerDifferences)
    .where(isOpen)
    .orderBy(asc(ledgerDifferences.foundAt), asc(ledgerDifferences.id))
    .limit(LISTED)

  const wentBack = await hasGoneBack(db)

  const worstFirst = Object.keys(WORDS)
  const groups = counts
    .toSorted(
      (a, b) =>
        worstFirst.indexOf(a.type) - worstFirst.indexOf(b.type) ||
        Number(a.isClaimed) - Number(b.isClaimed)
    )
    .map((group) => ({
      type: group.type,
      count: group.count,
      ...(group.isClaimed
        ? CLAIMED
        : group.type !== 'orphaned_lock'
          ? WORDS[group.type]
          : wentBack
            ? WENT_BACK
            : group.count > RELEASE_LIMIT
              ? TOO_MANY
              : WORDS.orphaned_lock),
      journals: rows
        .filter(
          (row) => row.type === group.type && row.isClaimed === group.isClaimed
        )
        .map(({ kind, reference, foundAt }) => ({
          kind,
          reference,
          foundAt,
          isStuck: foundAt <= stuckSince(now),
        })),
    }))
  return { comparedAt: sweep?.comparedAt ?? null, groups }
}
