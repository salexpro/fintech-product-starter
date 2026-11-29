import type { AssetCode } from '../money/assets'
import {
  accountDefinition,
  balanceDelta,
  type AccountDefinition,
} from './accounts'
import type { Bucket } from './buckets'
import { LedgerError, type Journal } from './journal'

/**
 * An in-memory ledger with the same balance rules as the database: a
 * balance may not go below zero unless its account allows it. It keeps
 * no history. Tests use it as the model the real ledger must match, and
 * it can preview what a journal would do before posting it.
 */
export interface Book {
  /** Applies a journal, or throws and changes nothing. */
  apply(journal: Journal): void
  /** A balance on the account's normal side. Zero if never touched. */
  balance(account: string, asset: AssetCode, bucket: Bucket): bigint
  /** Every balance that is not zero, keyed `account|asset|bucket`. */
  balances(): Map<string, bigint>
  /**
   * Debit-normal balances minus credit-normal balances for each asset.
   * All zero in a ledger where every journal balanced.
   */
  netByAsset(): Map<AssetCode, bigint>
}

export class InsufficientBalanceError extends LedgerError {
  override name = 'InsufficientBalanceError'

  constructor(
    readonly account: string,
    readonly asset: AssetCode,
    readonly bucket: Bucket
  ) {
    super(
      'INSUFFICIENT_BALANCE',
      `Not enough ${asset} in ${bucket} of ${account}`
    )
  }
}

const keyOf = (account: string, asset: string, bucket: string) =>
  `${account}|${asset}|${bucket}`

export function createBook(
  definitionOf: (code: string) => AccountDefinition = accountDefinition
): Book {
  const amounts = new Map<string, bigint>()

  return {
    apply(journal) {
      const next = new Map<string, bigint>()
      for (const entry of journal.entries) {
        const account = definitionOf(entry.account)
        const key = keyOf(entry.account, entry.asset, entry.bucket)
        const amount =
          (amounts.get(key) ?? 0n) + balanceDelta(entry, account.normalSide)
        if (amount < 0n && !account.allowNegative) {
          throw new InsufficientBalanceError(
            entry.account,
            entry.asset,
            entry.bucket
          )
        }
        next.set(key, amount)
      }
      for (const [key, amount] of next) amounts.set(key, amount)
    },

    balance(account, asset, bucket) {
      return amounts.get(keyOf(account, asset, bucket)) ?? 0n
    },

    balances() {
      return new Map([...amounts].filter(([, amount]) => amount !== 0n))
    },

    netByAsset() {
      const net = new Map<AssetCode, bigint>()
      for (const [key, amount] of amounts) {
        const [account, asset] = key.split('|') as [string, AssetCode]
        const signed =
          definitionOf(account).normalSide === 'debit' ? amount : -amount
        net.set(asset, (net.get(asset) ?? 0n) + signed)
      }
      return net
    },
  }
}
