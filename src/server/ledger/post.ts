import 'server-only'

import type { Journal } from '~domain/ledger/journal'
import type { Tx } from '~server/db/client'

import {
  JournalConflictError,
  JournalNotNewError,
  LedgerAheadError,
} from './errors'
import type { RecordRef } from './port'
import { ledger } from './store'

export const { post, posted } = ledger

/**
 * Posts the lock of a record that is being made, which has to be new. A
 * lock that is there already belongs to a request that came before, under
 * the same key: it may have been given back since. So a replay is refused
 * here, and so is one under the same reference with another amount, as a
 * market buy asks for once the price has moved. With TigerBeetle, so is
 * another lock than the one a lost request under that key left there.
 *
 * With TigerBeetle, the lock a lost transaction left is not refused. The
 * record that asks again takes it over.
 *
 * @throws JournalNotNewError, and what post() throws
 */
export async function postNew(
  tx: Tx,
  about: RecordRef,
  lock: Journal
): Promise<void> {
  let replayed: boolean
  try {
    ;[{ replayed }] = await post(tx, about, lock)
  } catch (error) {
    // Nobody has decided anything about a new record. So what TigerBeetle has
    // on it is from the request that came before, or the lock being given back
    if (
      !(error instanceof JournalConflictError) &&
      !(error instanceof LedgerAheadError)
    ) {
      throw error
    }
    throw new JournalNotNewError(lock, { cause: error })
  }
  if (replayed) throw new JournalNotNewError(lock)
}

class Undo extends Error {}

/**
 * Whether the lock of a record that is being made is in the ledger already.
 * Only with TigerBeetle, and only when the same request ran before and was
 * lost after its lock was in. The post that follows takes it over (postNew).
 *
 * To ask is to write down what is found, so that is undone here and left to
 * the post.
 */
export async function isLockOfLostRun(
  tx: Tx,
  about: RecordRef,
  lock: Journal
): Promise<boolean> {
  let found = false
  try {
    await tx.transaction(async (savepoint) => {
      found = (await posted(savepoint, about, lock)).length > 0
      throw new Undo()
    })
  } catch (error) {
    if (!(error instanceof Undo)) throw error
  }
  return found
}

/**
 * What a lost run posted about a record, of these journals. For a run that is
 * not the first (ranBefore), before it asks a provider to act once more.
 *
 * With TigerBeetle, the run before may have given the money back because the
 * provider refused, and only TigerBeetle has it. Its chain may even still be
 * on the way. If the provider then took what it had refused, the money would
 * be out and back at once. So this takes the next turn first, with a post of
 * nothing: what has not landed by now never will. What has landed is read.
 *
 * With Postgres nothing of a lost run is left, and nothing is asked.
 */
export async function leftByLostRun(
  tx: Tx,
  about: RecordRef,
  ...journals: readonly Journal[]
): Promise<Journal[]> {
  try {
    await post(tx, about)
    return []
  } catch (error) {
    if (!(error instanceof LedgerAheadError)) throw error
    return posted(tx, about, ...journals)
  }
}
