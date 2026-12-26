import { ASSETS, isAssetCode } from '~domain/money/assets'
import type { ApiAsset } from '~lib/api/types'

/** How an asset is written: its symbol and how many decimals to show. */
export function displayOf(asset: ApiAsset): {
  symbol: string | undefined
  minDecimals: number
  maxDecimals: number
} {
  // The server names the asset and its scale. How to show it is the
  // interface's own knowledge, and an asset it has not heard of yet
  // still shows, with every decimal.
  if (!isAssetCode(asset.code)) {
    return { symbol: undefined, minDecimals: 0, maxDecimals: asset.scale }
  }
  const known = ASSETS[asset.code]
  return {
    symbol: 'symbol' in known ? known.symbol : undefined,
    ...known.display,
  }
}

/** Whether an amount the API sent is zero, whatever its decimals. */
export const isZero = (amount: string): boolean => /^-?0+(\.0+)?$/.test(amount)
