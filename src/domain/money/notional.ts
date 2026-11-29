import { getAsset, type InstrumentDefinition } from './assets'
import { multiplyUnitsByRate, rescale, type RoundingMode } from './decimal'

/**
 * The rounding rule for trades and conversions.
 *
 * A quantity times a price rarely lands on a whole cent, so every trade
 * has to round, and the rule is fixed here instead of at each call site:
 *
 * - A buy rounds the notional up. The customer pays the next cent.
 * - A sell rounds the proceeds down. The customer receives the cent
 *   below.
 *
 * Both round against the customer by less than one minor unit. The
 * platform is then never short by a fraction it cannot pay out, and the
 * ledger never books money that does not exist.
 */
export type TradeSide = 'buy' | 'sell'

export const TRADE_ROUNDING: Record<TradeSide, RoundingMode> = {
  buy: 'up',
  sell: 'down',
}

export interface NotionalInput {
  instrument: InstrumentDefinition
  side: TradeSide
  /** Quantity in minor units of the base asset. */
  quantity: bigint
  /** Price of one whole unit, at the instrument's price scale. */
  price: bigint
}

/** What a fill costs (buy) or pays (sell), in the quote asset's minor units. */
export function notional({
  instrument,
  side,
  quantity,
  price,
}: NotionalInput): bigint {
  return multiplyUnitsByRate(
    quantity,
    getAsset(instrument.baseAsset).scale,
    { value: price, scale: instrument.priceScale },
    getAsset(instrument.quoteAsset).scale,
    TRADE_ROUNDING[side]
  )
}

/**
 * Moves an amount between two assets pegged one to one, such as USD and
 * ACUSD. Going to more decimals is exact. Going to fewer rounds down, so
 * the amount paid out is never more than the amount taken in.
 */
export function convertAtPar(
  amount: bigint,
  fromScale: number,
  toScale: number
): bigint {
  return rescale(amount, fromScale, toScale, 'down')
}
