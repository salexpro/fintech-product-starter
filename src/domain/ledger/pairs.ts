import type { AssetCode } from '../money/assets'
import type { Bucket } from './buckets'
import type { Entry, Journal } from './journal'

/** One side of a pair: a bucket of an account. */
export interface PairSide {
  readonly account: string
  readonly bucket: Bucket
}

/** An amount of one asset that leaves one bucket for another. */
export interface Pair {
  readonly asset: AssetCode
  readonly amount: bigint
  readonly debit: PairSide
  readonly credit: PairSide
}

const sideOf = ({ account, bucket }: Entry): PairSide => ({ account, bucket })

/**
 * A journal as pairs of one debit and one credit, for a store that moves
 * money in transfers. Together they move exactly what the entries say.
 *
 * Within each asset it takes the debits and the credits in the journal's
 * own order and matches them from the front. An entry larger than its
 * partner goes on to the next one, so any balanced journal has pairs. In
 * the templates the amounts match, and it is one pair for two entries.
 *
 * An account bucket is in a journal once, so all its pairs move it the
 * same way. A limit on it therefore refuses the pairs exactly when it
 * would refuse the entries, whatever they were matched with.
 *
 * The order of the pairs is part of their ids. A journal sent again has to
 * give the same ones, so this never changes what it answers.
 */
export function pairsOf({ entries }: Pick<Journal, 'entries'>): Pair[] {
  const pairs: Pair[] = []
  for (const asset of new Set(entries.map((entry) => entry.asset))) {
    const [debits, credits] = (['debit', 'credit'] as const).map((direction) =>
      entries
        .filter(
          (entry) => entry.asset === asset && entry.direction === direction
        )
        .map((entry) => ({ side: sideOf(entry), left: entry.amount }))
    )
    while (debits.length > 0 && credits.length > 0) {
      const [debit] = debits
      const [credit] = credits
      const amount = debit.left < credit.left ? debit.left : credit.left
      pairs.push({ asset, amount, debit: debit.side, credit: credit.side })
      debit.left -= amount
      credit.left -= amount
      if (debit.left === 0n) debits.shift()
      if (credit.left === 0n) credits.shift()
    }
  }
  return pairs
}
