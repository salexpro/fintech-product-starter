import 'server-only'

import type { Journal } from '~domain/ledger/journal'
import type { Tx } from '~server/db/client'
import type { ledgerJournals } from '~server/db/schema'

/** A journal as the ledger keeps it. */
export type PostedJournal = typeof ledgerJournals.$inferSelect

export interface PostResult {
  journal: PostedJournal
  /** True when the journal was already there and nothing changed. */
  replayed: boolean
}

/** What a flow asks of the ledger to move money. */
export interface LedgerPort {
  /**
   * Posts the journals of one commit point: everything the transaction
   * `tx` moves. A flow collects them and calls this once. They are
   * taken in the order given, each against the balances the ones before
   * it left, and all of them land or none does. The answer has one
   * result for each, in the same order. None at all is fine, for a step
   * that turns out to move nothing.
   *
   * When it throws, `tx` is as it was before the call and can still be
   * used, for example to record why a transfer failed.
   *
   * @throws UnknownAccountError, InsufficientFundsError, JournalConflictError
   */
  post(tx: Tx, ...journals: readonly Journal[]): Promise<PostResult[]>
}
