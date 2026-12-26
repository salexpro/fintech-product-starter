import 'server-only'

import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  type SQL,
} from 'drizzle-orm'

import { TURN_LEDGER } from '~domain/ledger/codes'
import { withTx, type Db, type Tx } from '~server/db/client'
import { isLockTimeout } from '~server/db/errors'
import {
  ledgerDifferences,
  ledgerSweep,
  ledgerTurns,
  orderFills,
} from '~server/db/schema'
import { describeError, stackFrames } from '~server/describe-error'
import { deadlineAfter, type Deadline } from '~server/work/budget'
import type { SweepContext, SweepResult } from '~server/work/sweepers'

import { thisPostgres, tigerBeetleNamespace } from '../choice'
import { countStuckDifferences, RELEASE_LIMIT } from '../differences'
import { tigerBeetle } from './client'
import { compare, type Found, type JournalName } from './compare'
import { intToUuid, namespaceTag } from './ids'
import { filterOf } from './records'
import { claim, NotOrphanedError, release } from './release'

/**
 * The job that compares TigerBeetle with the register, on every run of
 * background work:
 *
 *   1. the journals behind the transfers that TigerBeetle wrote since
 *   2. the journals of the records that were posted about since
 *
 * What differs is written down in ledger_differences. A step that runs again
 * takes a turn of its record, so the second of the two also finds what is over
 * by now. Then the locks of lost requests are given back (release.ts). Nothing
 * else is ever put right here.
 *
 * It goes a page or a lock at a time, each in a transaction of its own that
 * holds the one row of ledger_sweep. So a run that is out of time or dies is
 * picked up by the next one, and two runs never do the same at once.
 */

/** Transfers or records that one transaction looks at. */
const PAGE = 200

/** References in one query. An order can have thousands of fills. */
const REFERENCES = 5_000

/**
 * How old a transfer has to be. The request that sent a younger one is most
 * often still at work. Nothing rests on it being over by then.
 */
const MIN_AGE_MS = 60_000

/** TigerBeetle counts nanoseconds since 1970. */
const nanoseconds = (ms: number) => BigInt(ms) * 1_000_000n

/** What a comparison looks at: all that is not younger than this. */
const oldEnough = (now: Date, minAgeMs = MIN_AGE_MS) =>
  nanoseconds(now.getTime() - minAgeMs)

interface Page {
  /** Differences that were found or are over. */
  changed: number
  more: boolean
}

type Sweep = typeof ledgerSweep.$inferSelect
type Step = (tx: Tx, sweep: Sweep) => Promise<Page>

/** Runs a step with the sweep locked. Null when another run is at it. */
const withSweep = <T>(db: Db, step: (tx: Tx, sweep: Sweep) => Promise<T>) =>
  withTx(db, async (tx) => {
    const [sweep] = await tx
      .select()
      .from(ledgerSweep)
      .for('update', { skipLocked: true })
    return sweep ? step(tx, sweep) : null
  })

/**
 * Compares what there is under these references, and writes down what is new
 * and what is over. Returns how many that were.
 */
async function check(
  tx: Tx,
  references: readonly string[],
  now: Date,
  until: bigint
): Promise<number> {
  if (references.length === 0) return 0
  if (references.length > REFERENCES) {
    return (
      (await check(tx, references.slice(0, REFERENCES), now, until)) +
      (await check(tx, references.slice(REFERENCES), now, until))
    )
  }
  const found = await compare(
    tx,
    await tigerBeetleNamespace(tx),
    references,
    until
  )
  const open = await tx
    .select()
    .from(ledgerDifferences)
    .where(
      and(
        inArray(ledgerDifferences.reference, [...references]),
        isNull(ledgerDifferences.endedAt),
        // A claimed lock is in the register, and is over once it is back
        isNull(ledgerDifferences.claimedAt)
      )
    )
  const isIn = (all: readonly (JournalName & { type: string })[], one: Found) =>
    all.some(
      ({ type, kind, reference }) =>
        type === one.type && kind === one.kind && reference === one.reference
    )
  const over = open.filter((one) => !isIn(found, one))
  const added = found.filter((one) => !isIn(open, one))

  if (over.length > 0) {
    await tx
      .update(ledgerDifferences)
      .set({ endedAt: now })
      .where(
        inArray(
          ledgerDifferences.id,
          over.map(({ id }) => id)
        )
      )
  }
  if (added.length > 0) {
    await tx
      .insert(ledgerDifferences)
      .values(added.map((difference) => ({ ...difference, foundAt: now })))
  }
  return over.length + added.length
}

/**
 * The transfers after the last one that was looked at. TigerBeetle writes
 * them one after another, each with a later timestamp than all before it, so
 * none can appear behind that one.
 *
 * The position is the timestamp of a transfer that was read, never a time of
 * our own clock: that can be ahead of TigerBeetle's. The page starts with that
 * transfer again. If it is gone, this TigerBeetle is not the one that was read
 * before, and what it writes may well be behind the position.
 *
 * Only the names are taken from here, and each journal is then read whole. So
 * it does not matter where in a chain a page ends, or that a guard names none.
 */
const readTransfers =
  (now: Date, until: bigint): Step =>
  async (tx, { transfersTo }) => {
    if (until < transfersTo) return { changed: 0, more: false }
    const page = await tigerBeetle.queryTransfers(
      filterOf({
        user_data_64: namespaceTag(await tigerBeetleNamespace(tx)),
        timestamp_min: transfersTo,
        timestamp_max: until,
        limit: PAGE,
      })
    )
    if (transfersTo > 0n && page[0]?.timestamp !== transfersTo) {
      throw new Error(
        'TigerBeetle no longer has the last transfer that was compared. It lost data, or it is not the one this database belongs to'
      )
    }
    const references = new Set(
      page
        .filter(({ ledger }) => ledger !== TURN_LEDGER)
        .map((transfer) => intToUuid(transfer.user_data_128))
    )
    const changed = await check(tx, [...references], now, until)
    // With the differences or not at all, so that nothing is passed by
    const last = page.at(-1)?.timestamp ?? 0n
    if (last > transfersTo)
      await tx.update(ledgerSweep).set({ transfersTo: last })
    return { changed, more: page.length === PAGE }
  }

/**
 * The records whose turns have moved on since they were last looked at. Their
 * journals committed, so TigerBeetle has to have them, however new they are.
 *
 * The clock of this run may be behind that of the run that read the transfers.
 * What that one has read is old enough here too, or a difference it wrote down
 * would end as "not looked at yet", behind the position, and never be found.
 */
const readTurns =
  (now: Date, until: bigint): Step =>
  async (tx, { transfersTo }) => {
    // A post that is under way holds its row, and is looked at after it
    const page = await tx
      .select({ record: ledgerTurns.record })
      .from(ledgerTurns)
      .where(gt(ledgerTurns.turn, ledgerTurns.checked))
      .orderBy(asc(ledgerTurns.record))
      .limit(PAGE)
      .for('update', { skipLocked: true })
    if (page.length === 0) return { changed: 0, more: false }
    const records = page.map(({ record }) => record)

    // Journals are filed under their record, but those of a fill under it
    const ids = records.map((record) => record.split(':')[1])
    const fills = await tx
      .select({ id: orderFills.id })
      .from(orderFills)
      .where(inArray(orderFills.orderId, ids))
    const references = [...ids, ...fills.map(({ id }) => id)]
    const changed = await check(
      tx,
      references,
      now,
      until > transfersTo ? until : transfersTo
    )
    await tx
      .update(ledgerTurns)
      .set({ checked: ledgerTurns.turn })
      .where(inArray(ledgerTurns.record, records))
    return { changed, more: page.length === PAGE }
  }

/** The locks of lost requests that nobody has claimed yet, up to `limit`. */
export const orphanedLocks = (db: Db, limit: number) =>
  openLocks(db, isNull(ledgerDifferences.claimedAt), limit)

const openLocks = (db: Db, which: SQL, limit: number) =>
  db
    .select()
    .from(ledgerDifferences)
    .where(
      and(
        eq(ledgerDifferences.type, 'orphaned_lock'),
        isNull(ledgerDifferences.endedAt),
        which
      )
    )
    .orderBy(asc(ledgerDifferences.foundAt))
    .limit(limit)

/**
 * Gives back the locks of lost requests, and returns how many. A lock that
 * fails is logged and left for the next run, and keeps none of the others.
 *
 * With more than `limit` of them at once it claims none: then it was most
 * likely not the requests that were lost, but Postgres that went back to a
 * backup, and what they locked money for may have gone on. When Postgres is
 * known to have gone back, one is enough, and `claim` refuses each.
 */
export async function giveBackLocks(
  db: Db,
  now: Date,
  deadline: Deadline = deadlineAfter(Infinity),
  limit = RELEASE_LIMIT
): Promise<number> {
  /** Whether the step was done. */
  const attempt = async (
    step: typeof claim,
    lock: Awaited<ReturnType<typeof openLocks>>[number]
  ) => {
    if (deadline.expired()) return false
    try {
      const done = await withSweep(db, async (tx) => {
        await step(tx, lock, now)
        return true
      })
      return done ?? false
    } catch (error) {
      // A request has it after all, or may have it. The next run sees
      if (error instanceof NotOrphanedError || isLockTimeout(error)) {
        return false
      }
      console.error(
        JSON.stringify({
          event: 'ledger.lock.not_given_back',
          reference: lock.reference,
          error: describeError(error),
          stack: stackFrames(error),
        })
      )
      return false
    }
  }

  const orphaned = await orphanedLocks(db, limit + 1)
  if (orphaned.length <= limit) {
    for (const lock of orphaned) await attempt(claim, lock)
  }
  let released = 0
  const claimed = isNotNull(ledgerDifferences.claimedAt)
  for (const lock of await openLocks(db, claimed, PAGE)) {
    if (await attempt(release, lock)) released += 1
  }
  return released
}

/**
 * Compares all there is, and gives nothing back. `done` is false when it was
 * out of time, or another run was at it.
 *
 * With `youngToo` it leaves out nothing, for a person who has to know of every
 * lock. Those of requests that are still open are then among them.
 */
export async function compareAll(
  db: Db,
  now: Date,
  deadline: Deadline = deadlineAfter(Infinity),
  { youngToo = false } = {}
): Promise<{ changed: number; done: boolean }> {
  // A day ahead, so that no clock that is wrong leaves something out
  const until = oldEnough(now, youngToo ? -86_400_000 : MIN_AGE_MS)
  let changed = 0
  for (const read of [readTransfers, readTurns]) {
    const step = read(now, until)
    let more = true
    while (more) {
      const page = deadline.expired() ? null : await withSweep(db, step)
      if (!page) return { changed, done: false }
      changed += page.changed
      more = page.more
    }
  }
  await db.update(ledgerSweep).set({ comparedAt: now })
  return { changed, done: true }
}

/**
 * Says that this Postgres has all it should, for a person who has looked at
 * every lock there is (compareAll with `youngToo`). They are of lost requests
 * then, and so are those that are found from here on.
 */
export const trustPostgres = (db: Db) =>
  db.update(ledgerSweep).set({ postgres: thisPostgres })

/** One run of it. `stuck` counts the differences that are open for long. */
export async function sweep(
  db: Db,
  { now, budgetMs }: SweepContext
): Promise<SweepResult> {
  const deadline = deadlineAfter(budgetMs)
  const { changed, done } = await compareAll(db, now, deadline)
  // Only with all of them in front of it can it tell few locks from many
  const released = done ? await giveBackLocks(db, now, deadline) : 0
  return {
    handled: changed + released,
    stuck: await countStuckDifferences(db, now),
  }
}
