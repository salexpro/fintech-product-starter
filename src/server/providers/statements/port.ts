import 'server-only'

import type { BankStatement } from '~domain/reconciliation/statement'

/**
 * Statements of the platform's own bank account. It is a kind apart
 * from the rails: many platforms move money through one vendor and read
 * their statements from the bank itself.
 */
export interface StatementsPort {
  /**
   * The statement that follows the one with `afterSequence`, or the
   * first one there is when that is null. Null when the bank has not
   * published it yet. The same question gets the same statement for
   * good. A statement that arrives as a file is parsed by the adapter.
   *
   * @throws ProviderError, retryable for an outage
   */
  nextStatement(input: {
    afterSequence: number | null
    /** The reading of the app's clock at the call. */
    now: Date
  }): Promise<BankStatement | null>
}
