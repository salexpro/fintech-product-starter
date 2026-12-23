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
