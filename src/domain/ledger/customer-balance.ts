import type { Bucket } from './buckets'

/**
 * What a customer is shown of one asset. The ledger keeps six buckets.
 * A person needs three figures:
 *
 * - `available`: free to use now.
 * - `pending`: on its way to them and not final. An unsettled deposit
 *   sits in the ledger's `pending` bucket, and stablecoin that was
 *   submitted to the chain and is not confirmed sits in `due`. To the
 *   customer both are the same thing: theirs soon, not spendable yet.
 * - `locked`: set aside for something they asked for that is in
 *   flight, such as a withdrawal or an open order.
 *
 * `reserved` and `circulation` are the platform's own buckets. A
 * customer account never holds them, and they count toward nothing
 * here.
 */
export interface CustomerFigures {
  available: bigint
  pending: bigint
  locked: bigint
}

const FIGURE_OF: Partial<Record<Bucket, keyof CustomerFigures>> = {
  available: 'available',
  pending: 'pending',
  due: 'pending',
  locked: 'locked',
}

/** The three figures from the bucket rows of one account and asset. */
export function customerFigures(
  rows: Iterable<{ bucket: Bucket; amount: bigint }>
): CustomerFigures {
  const figures: CustomerFigures = { available: 0n, pending: 0n, locked: 0n }
  for (const { bucket, amount } of rows) {
    const figure = FIGURE_OF[bucket]
    if (figure) figures[figure] += amount
  }
  return figures
}
