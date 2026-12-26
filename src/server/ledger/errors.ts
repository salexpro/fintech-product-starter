import 'server-only'

import type { AssetCode } from '~domain/money/assets'
import type { Bucket } from '~domain/ledger/buckets'
import type { Journal } from '~domain/ledger/journal'

import type { RecordRef } from './port'

/** A journal names an account code that has no row in ledger_accounts. */
export class UnknownAccountError extends Error {
  override name = 'UnknownAccountError'

  constructor(readonly codes: string[]) {
    super(`Unknown ledger account: ${codes.join(', ')}`)
  }
}

/**
 * The journal would take a balance below zero. Nothing of the journal
 * was kept.
 */
export class InsufficientFundsError extends Error {
  override name = 'InsufficientFundsError'

  constructor(
    readonly account: string,
    readonly asset: AssetCode,
    readonly bucket: Bucket,
    readonly balance: bigint,
    readonly needed: bigint
  ) {
    super(`Not enough ${asset} in ${bucket} of ${account}`)
  }
}

/**
 * The journal collides with one already posted without being the same
 * journal: the same kind and reference with other entries, a second
 * reversal of one journal, or one that was posted about another record.
 * This is a bug in the caller, never a retry. With TigerBeetle it is also
 * one that was refused too often, and can never be posted any more.
 */
export class JournalConflictError extends Error {
  override name = 'JournalConflictError'

  constructor(
    readonly reason:
      | 'DIFFERENT_ENTRIES'
      | 'ALREADY_REVERSED'
      | 'NOT_POSTED'
      | 'OTHER_RECORD'
      | 'REFUSED_TOO_OFTEN',
    message: string
  ) {
    super(message)
  }
}

/**
 * The lock of a new record is in the ledger already, or one under the same
 * reference with another amount is. The request came before, so its key is
 * spent (postNew).
 */
export class JournalNotNewError extends Error {
  override name = 'JournalNotNewError'

  constructor({ kind, reference }: Journal, options?: ErrorOptions) {
    super(`A ${kind} journal for ${reference} was posted before`, options)
  }
}

/**
 * TigerBeetle holds a post about this record that Postgres does not know,
 * and the call does not name what it moved. A transaction was lost after it
 * had posted, and this one decided something else. Nothing was posted: the
 * two must not mix. It passes once the first is asked for again.
 */
export class LedgerAheadError extends Error {
  override name = 'LedgerAheadError'

  constructor(
    readonly about: RecordRef,
    /** The kinds of the journals in that post which the call does not name. */
    readonly moved: readonly string[],
    /** The kinds of the journals that this call wanted to post. */
    readonly wanted: readonly string[] = []
  ) {
    super(
      `TigerBeetle holds a post about ${about.type} ${about.id} that has no record: ${moved.join(', ')}`
    )
  }
}

/**
 * The journals of one post are more than TigerBeetle takes in one request,
 * so they cannot land together. None of them did.
 */
export class PostTooLargeError extends Error {
  override name = 'PostTooLargeError'

  constructor(options?: ErrorOptions) {
    super('Too many journals to post at once', options)
  }
}

/**
 * The database that holds the ledger gave no answer to a read, so there is
 * nothing to show. Nothing changed.
 */
export class LedgerUnreachableError extends Error {
  override name = 'LedgerUnreachableError'

  constructor(options?: ErrorOptions) {
    super('The ledger did not answer', options)
  }
}

/**
 * A write was sent to the database that holds the ledger and no answer came
 * back. It may have happened, or may still happen. Only sending the same
 * ids again tells.
 */
export class LedgerOutcomeUnknownError extends Error {
  override name = 'LedgerOutcomeUnknownError'

  constructor(options?: ErrorOptions) {
    super('The ledger did not say whether the write happened', options)
  }
}
