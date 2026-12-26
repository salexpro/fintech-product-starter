import {
  ASSETS,
  INSTRUMENTS,
  type AssetCode,
  type InstrumentSymbol,
} from '../money/assets'
import { convertAtPar, notional } from '../money/notional'

/**
 * What a customer has, in dollars.
 *
 * A total is a sum of values, one for each asset, and each of them is
 * rounded to the cent before it is added. So the lines on screen always
 * add up to the total above them.
 */

/** Whether an asset is a share, whose value needs a price. */
export function isShare(asset: AssetCode): asset is InstrumentSymbol {
  return Object.hasOwn(INSTRUMENTS, asset)
}

/**
 * The value of an amount of an asset, in cents.
 *
 * - Dollars are worth what they say.
 * - The stablecoin is worth a dollar each.
 * - Shares are worth what selling them at `price` would pay, by the
 *   rule every sell follows (TRADE_ROUNDING): the cent below. A total
 *   never says a cent more than there is.
 */
export function valueInCents(
  asset: AssetCode,
  amount: bigint,
  price: bigint | null
): bigint {
  if (!isShare(asset)) {
    return convertAtPar(amount, ASSETS[asset].scale, ASSETS.USD.scale)
  }
  if (price === null) {
    throw new RangeError(`The value of ${asset} needs its price`)
  }
  return notional({
    instrument: INSTRUMENTS[asset],
    side: 'sell',
    quantity: amount,
    price,
  })
}
