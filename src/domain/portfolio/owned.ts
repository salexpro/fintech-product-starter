import type { Bucket } from '../ledger/buckets'
import { ASSET_CODES, type AssetCode } from '../money/assets'

/**
 * The buckets of a customer's account that count toward their total.
 *
 * - `available` and `locked`. What is set aside for a withdrawal or an
 *   order is still theirs until it leaves.
 * - `due`. Stablecoin that is being minted: the dollars for it have
 *   left the account already, and without this the total would dip for
 *   as long as the chain takes.
 *
 * `pending` does not count. It is a deposit the bank has not sent yet,
 * and may send back. It joins the total on the day it arrives.
 */
export const OWNED_BUCKETS = [
  'available',
  'locked',
  'due',
] as const satisfies readonly Bucket[]

const isOwned = (bucket: Bucket) =>
  (OWNED_BUCKETS as readonly Bucket[]).includes(bucket)

/** What one customer has of one asset, in minor units. */
export interface Position {
  asset: AssetCode
  available: bigint
  /** Set aside for a request in flight. Counted. */
  locked: bigint
  /** Being delivered to them, such as stablecoin on its way. Counted. */
  due: bigint
  /** A deposit that has not arrived. Not counted. */
  pending: bigint
  /** What counts: available, locked and due together. */
  owned: bigint
}

/**
 * The bucket rows of one customer's account as one position per asset:
 * dollars, the stablecoin, then shares.
 */
export function positionsOf(
  rows: Iterable<{ asset: AssetCode; bucket: Bucket; amount: bigint }>
): Position[] {
  const byAsset = new Map<AssetCode, Position>()
  for (const { asset, bucket, amount } of rows) {
    const position = byAsset.get(asset) ?? {
      asset,
      available: 0n,
      locked: 0n,
      due: 0n,
      pending: 0n,
      owned: 0n,
    }
    byAsset.set(asset, position)
    if (bucket === 'pending') position.pending += amount
    if (!isOwned(bucket)) continue
    position[bucket as (typeof OWNED_BUCKETS)[number]] += amount
    position.owned += amount
  }
  return [...byAsset.values()].sort(
    (a, b) => ASSET_CODES.indexOf(a.asset) - ASSET_CODES.indexOf(b.asset)
  )
}
