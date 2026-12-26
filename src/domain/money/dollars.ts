import { ASSETS } from './assets'
import { formatDecimal, rescale } from './decimal'

/**
 * Dollars and ACUSD in one sum, one ACUSD for one dollar, as the limits
 * and a second person's approval count them.
 *
 * The sum has the six decimals of ACUSD, the finer of the two, so cents
 * and tokens add up with nothing rounded away.
 */
export type DollarAsset = 'USD' | 'ACUSD'

const SUM_SCALE = ASSETS.ACUSD.scale

export const isDollarAsset = (code: string): code is DollarAsset =>
  code === 'USD' || code === 'ACUSD'

/** An amount of either asset as a part of such a sum. */
export const inDollars = (asset: DollarAsset, amount: bigint): bigint =>
  rescale(amount, ASSETS[asset].scale, SUM_SCALE, 'down')

/**
 * How much of an asset a sum is, for what may still move. Less than the
 * smallest unit of the asset is left out.
 */
export const outOfDollars = (asset: DollarAsset, sum: bigint): bigint =>
  rescale(sum, SUM_SCALE, ASSETS[asset].scale, 'down')

/**
 * A sum in cents, for what has moved. A part of a cent counts as one, so
 * what is used is never shown as less than it is.
 */
export const usedCents = (sum: bigint): bigint =>
  rescale(sum, SUM_SCALE, ASSETS.USD.scale, 'up')

/** The same as a decimal, "25.00". */
export const usedDollars = (sum: bigint): string =>
  formatDecimal(usedCents(sum), ASSETS.USD.scale)
