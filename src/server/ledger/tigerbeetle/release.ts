import 'server-only'

import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'

import { journalCode } from '~domain/ledger/codes'
import {
  buildJournal,
  credit,
  debit,
  reverseJournal,
  type Journal,
} from '~domain/ledger/journal'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'
import {
  ledgerAccounts,
  ledgerDifferences,
  ledgerJournals,
} from '~server/db/schema'

import { tigerBeetleNamespace } from '../choice'
import { hasGoneBack } from '../differences'
import { UnknownAccountError } from '../errors'
import type { RecordRef } from '../port'
import { tigerBeetle } from './client'
import { intToUuid, namespaceTag, uuidToInt } from './ids'
import { plansFor, post, postedUnder, register } from './post'
import { filterOf, placeOf } from './records'
import { lastDecision, takeTurn } from './turns'

/**
 * Giving back the lock of a request that was lost: TigerBeetle has it, and
 * Postgres knows nothing of it.
 *
 * Postgres decides whose the lock is, in two transactions:
 *
 *   1. The claim writes the lock in the register and takes its turn, as the
 *      request would have. The register has room for one, so either the
 *      request has it or the claim does.
 *   2. The release posts the journal that undoes it.
 *
 * The claim commits before the release is sent. If one transaction did both
 * and was lost, TigerBeetle would hold the lock and what undid it, and
 * Postgres neither. The turns (turns.ts) keep a request from taking over a
 * lock that is gone. But nothing would tell this from a record that Postgres
 * lost, so nothing could put it right.
 */

type Difference = typeof ledgerDifferences.$inferSelect

/** The kinds that lock money for a request, and the record it makes. */
const LOCKS: Readonly<Record<string, RecordRef['type']>> = {
  'withdrawal.locked': 'transfer',
  'trade.buy.locked': 'order',
  'trade.sell.locked': 'order',
  'conversion.mint.locked': 'conversion',
  'conversion.burn.locked': 'conversion',
}

/** The record a lock was posted about. Null for a journal that is none. */
export const lockedFor = (kind: string, id: string): RecordRef | null =>
  Object.hasOwn(LOCKS, kind) ? { type: LOCKS[kind], id } : null

/** Longer than a request takes that is not waiting for anything. */
const WAIT_FOR_REQUEST = '1s'

/** The lock is not there to be given back, or not any more. */
export class NotOrphanedError extends Error {
  override name = 'NotOrphanedError'
}

/** A lock as TigerBeetle holds it, which is all there is of it. */
async function lockIn(
  tx: Tx,
  namespace: string,
  { kind, reference }: Difference
): Promise<Journal> {
  // One leg, from one bucket of the customer to another
  const [{ debit_account_id, credit_account_id, amount }] =
    await tigerBeetle.queryTransfers(
      filterOf({
        user_data_128: uuidToInt(reference),
        user_data_64: namespaceTag(namespace),
        code: journalCode(kind),
        limit: 1,
      })
    )
  const records = await tigerBeetle.lookupAccounts([
    debit_account_id,
    credit_account_id,
  ])
  const owners = records.map((record) => intToUuid(record.user_data_128))
  const accounts = await tx
    .select({ id: ledgerAccounts.id, code: ledgerAccounts.code })
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts.id, owners))
  const [from, to] = records.map((record, index) => {
    const account = accounts.find(({ id }) => id === owners[index])
    // Of a customer who is newer than this copy of Postgres
    if (!account) throw new UnknownAccountError([owners[index]])
    return { ...placeOf(record), code: account.code }
  })
  return buildJournal({
    kind,
    reference,
    entries: [
      debit(from.code, from.asset, from.bucket, amount),
      credit(to.code, to.asset, to.bucket, amount),
    ],
    memo: 'The request that locked this was lost',
  })
}

/** The lock of a difference as it is now, for one of the two steps. */
async function takeInHand(
  tx: Tx,
  { id }: Difference,
  { claimed }: { claimed: boolean }
) {
  const [row] = await tx
    .select()
    .from(ledgerDifferences)
    .where(
      and(
        eq(ledgerDifferences.id, id),
        isNull(ledgerDifferences.endedAt),
        (claimed ? isNotNull : isNull)(ledgerDifferences.claimedAt)
      )
    )
  if (!row) throw new NotOrphanedError()
  await tx.execute(
    sql`SELECT set_config('lock_timeout', ${WAIT_FOR_REQUEST}, true)`
  )
  const namespace = await tigerBeetleNamespace(tx)
  const lock = await lockIn(tx, namespace, row)
  return {
    namespace,
    lock,
    about: lockedFor(row.kind, row.reference)!,
  }
}

/**
 * Takes the lock for good. From the commit on, the request it was made for is
 * answered that its key is spent.
 *
 * A request that has the lock keeps it: one that has committed, and one that
 * is still open, however long it takes. So does one that a Postgres that went
 * back may have forgotten.
 *
 * @throws NotOrphanedError, or that it waited for a lock for too long. Then
 * the transaction has to be rolled back
 */
export async function claim(tx: Tx, difference: Difference, now: Date) {
  // Asked in here, because a standby can take over at any moment
  if (await hasGoneBack(tx)) throw new NotOrphanedError()
  const { namespace, lock, about } = await takeInHand(tx, difference, {
    claimed: false,
  })
  const plans = await plansFor(tx, namespace, [lock])
  // The register first and then the turn, as a post does it: two that take
  // them in another order can each wait for the other. An open request has
  // its row there, and this waits for it
  const { added } = await register(tx, plans)
  if (added.length === 0) throw new NotOrphanedError()
  let turn = await takeTurn(tx, about)

  // The lock has to be the last that was decided about the record. If
  // something was after it, the record did exist: Postgres is older than
  // TigerBeetle, and the money may be out
  const last = await lastDecision(namespace, about, turn)
  const under = last && (await postedUnder(last.guard.id, plans))
  if (under?.found.length !== 1 || under.others.length > 0) {
    throw new NotOrphanedError()
  }
  // The turns before it are of requests that found nothing to decide
  while (turn < last!.turn) turn = await takeTurn(tx, about)
  await tx
    .update(ledgerDifferences)
    .set({ claimedAt: now })
    .where(eq(ledgerDifferences.id, difference.id))
}

/**
 * Gives a claimed lock back, once: the journal that undoes another has one
 * id, so a run that was lost here is only asked for again.
 */
export async function release(tx: Tx, difference: Difference, now: Date) {
  const { lock, about } = await takeInHand(tx, difference, { claimed: true })
  const { kind, reference, uniqHash } = lock
  const back = reverseJournal(lock, {
    memo: 'Given back: the request that locked this was lost',
  })
  const [{ journalId }] = await tx
    .select({ journalId: ledgerJournals.id })
    .from(ledgerJournals)
    .where(eq(ledgerJournals.uniqHash, uniqHash))
  // Its own journal is a difference too, when a run before this one was lost
  // after it had posted it
  await tx
    .update(ledgerDifferences)
    .set({ endedAt: now })
    .where(
      and(
        eq(ledgerDifferences.reference, reference),
        inArray(ledgerDifferences.kind, [kind, back.kind]),
        isNull(ledgerDifferences.endedAt)
      )
    )
  await writeAudit(tx, {
    actor: { type: 'system' },
    action: 'ledger.journal.reverted',
    entity: { type: 'ledger_journal', id: journalId },
    severity: 'medium',
    trigger: 'system',
    after: { kind, reference, reason: 'request_lost' },
  })
  // The last write, so that nothing can fail once it is in
  await post(tx, about, back)
}
