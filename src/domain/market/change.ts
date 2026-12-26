import { divide } from '../money/decimal'

/** How far something moved: the difference, and what part of it that is. */
export interface Change {
  /** In the minor units of what moved. Below zero when it fell. */
  amount: bigint
  /** The same in hundredths of a percent of where it started. */
  bps: bigint
}

/**
 * The change from one price to another. The percent is rounded half up,
 * once, from the exact prices.
 */
export function changeBetween(from: bigint, to: bigint): Change {
  if (from <= 0n) throw new RangeError('A change is measured from above zero')
  const amount = to - from
  return { amount, bps: divide(amount * 10_000n, from, 'half-up') }
}
