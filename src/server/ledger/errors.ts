import 'server-only'

import type { AssetCode } from '~domain/money/assets'
import type { Bucket } from '~domain/ledger/buckets'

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
 * journal: the same kind and reference with other entries, or a second
 * reversal of one journal. This is a bug in the caller, never a retry.
 */
export class JournalConflictError extends Error {
  override name = 'JournalConflictError'

  constructor(
    readonly reason: 'DIFFERENT_ENTRIES' | 'ALREADY_REVERSED' | 'NOT_POSTED',
    message: string
  ) {
    super(message)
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
