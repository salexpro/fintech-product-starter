import 'server-only'

import type { Bucket } from '~domain/ledger/buckets'
import type { CustomerBalance } from '~domain/ledger/customer-balance'
import type { Journal } from '~domain/ledger/journal'
import type { AssetCode } from '~domain/money/assets'
import type { Executor, Tx } from '~server/db/client'
import type { ledgerJournals } from '~server/db/schema'

/**
 * The record a post is about: the one whose state it goes with. A fill is
 * no record of its own here. It is about its order.
 */
export interface RecordRef {
  type: 'transfer' | 'order' | 'conversion'
  id: string
}

/** A journal as the ledger keeps it. */
export type PostedJournal = typeof ledgerJournals.$inferSelect

export interface PostResult {
  journal: PostedJournal
  /**
   * True when a transaction that committed had posted the journal, so it
   * is as it was. False for one that a lost transaction left in
   * TigerBeetle: its record is only written now.
   */
  replayed: boolean
}

export interface Balance {
  asset: AssetCode
  bucket: Bucket
  /** Minor units, on the account's normal side. */
  amount: bigint
}

export interface LedgerHealth {
  /** True when every list below is empty. */
  ok: boolean
  /** Assets whose entries, over the whole ledger, do not sum to zero. */
  assetImbalances: { asset: string; net: bigint }[]
  /** Journals whose own entries do not balance for an asset. */
  unbalancedJournals: { journalId: string; asset: string; net: bigint }[]
  /**
   * Balances that differ from the sum of their entries. With TigerBeetle
   * also one that agrees, when what went in and out of it does not.
   */
  balanceMismatches: {
    account: string
    asset: string
    bucket: string
    balance: bigint
    entries: bigint
  }[]
}

/**
 * What the app asks of the ledger, whichever store keeps it. Both stores
 * keep the same contract (test/contracts/ledger-store.ts).
 *
 * TigerBeetle is outside the transaction. Its reads can throw
 * LedgerUnreachableError, and its posts LedgerOutcomeUnknownError as well.
 */
export interface LedgerPort {
  /**
   * Posts the journals of one commit point: everything the transaction
   * `tx` moves. A flow collects them and calls this once. They are
   * taken in the order given, each against the balances the ones before
   * it left, and all of them land or none does. The answer has one
   * result for each, in the same order.
   *
   * `about` is the record that is decided about. Hold its lock, or have
   * inserted it in `tx`. With TigerBeetle a run can lose its transaction
   * and still have its journals on the way there. The next run may decide
   * something else, and then only one of the two lands: this one, or it
   * throws LedgerAheadError. A decision that moves nothing is posted with
   * no journals, so that it counts as well.
   *
   * When it throws, `tx` is as it was before the call and can still be
   * used, for example to record why a transfer failed.
   *
   * @throws UnknownAccountError, InsufficientFundsError, JournalConflictError,
   * and with TigerBeetle LedgerAheadError, PostTooLargeError
   */
  post(
    tx: Tx,
    about: RecordRef,
    ...journals: readonly Journal[]
  ): Promise<PostResult[]>
  /**
   * Which of these journals are in the ledger, in the order given. Ask it
   * before undoing them, and then post, even if there is nothing to undo.
   * TigerBeetle may hold one whose transaction was lost: its record is
   * written here, so that it can be undone too. One it holds with other
   * amounts is not named, and the post that follows throws LedgerAheadError.
   */
  posted(
    tx: Tx,
    about: RecordRef,
    ...journals: readonly Journal[]
  ): Promise<Journal[]>
  /**
   * Every balance of an account, by its code. Buckets the account never
   * used are left out, and a balance can be zero.
   *
   * With TigerBeetle a balance can be ahead of `ledger_entries`: by a post
   * whose commit is on its way, or was lost. Whoever sets the two side by
   * side reads the entries first, so that it is never behind them, and
   * counts what it is ahead (notRecordedYet in src/domain/portfolio).
   */
  balances(db: Executor, accountCode: string): Promise<Balance[]>
  /**
   * The balances of one customer, one entry per asset: what is
   * available, what is pending and what is locked.
   *
   * Only assets the customer has held are listed. One that was held and
   * is now empty stays, with zeros. A customer who never held anything
   * gets an empty list.
   */
  customerBalances(db: Executor, customerId: string): Promise<CustomerBalance[]>
  /**
   * Checks the ledger against its own history. A healthy ledger returns
   * `ok: true`. Anything else means a write went around post(), and each
   * list says where to look. With TigerBeetle a balance also differs while a
   * step whose commit was lost has not run again, or while the lock of a lost
   * request was not given back.
   *
   * It reads every entry, so run it from a scheduled job or an ops page,
   * not on a request path.
   */
  health(db: Executor): Promise<LedgerHealth>
}
