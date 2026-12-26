import { ASSETS, PRICE_SCALE, SHARE_SCALE } from '../money/assets'
import { divide, pow10 } from '../money/decimal'
import type { OrderSide } from '../orders/order'

/**
 * What the shares somebody holds have cost them, at the average cost.
 *
 * - A buy adds the dollars it cost.
 * - A sale takes its part out at the average, so what is left has the same
 *   average as before.
 * - A position that went to zero starts again.
 *
 * It counts the cents that moved in the ledger, so the gain is what somebody
 * would have over what they paid. On a very small buy, the cent it is
 * rounded up to can show in the average.
 */

/** What a fill says about cost. */
export interface CostFill {
  side: OrderSide
  /** Share units. */
  quantity: bigint
  /** The cents it cost (buy) or paid (sell). */
  amount: bigint
}

export interface Cost {
  /** What the shares held now have cost together, in cents. */
  total: bigint
  /** What one whole share of them has cost, at the price scale. */
  averagePrice: bigint
}

/** A cent has this many parts while a cost is carried from fill to fill. */
const PARTS = pow10(12)

const TO_PRICE = pow10(SHARE_SCALE + PRICE_SCALE - ASSETS.USD.scale)

/**
 * The cost of what is owned, from the fills that brought it, oldest first.
 *
 * **Rounding.** The cost is kept with the number of shares it was for, and a
 * sale changes neither. So nothing is rounded there, and the average stays
 * the same to the last digit. Only a buy after a sale has to put the two
 * together, and it rounds to a millionth of a millionth of a cent. What is
 * shown is rounded once, at the end, to the nearest cent or ten thousandth
 * of a dollar, and up from the middle.
 *
 * Null when nothing is owned, or when the fills do not come to what is. With
 * the ledger in TigerBeetle a balance can be ahead of them for a while
 * (docs/ledger-tigerbeetle.md), and what those shares cost is not known yet.
 */
export function costOf(owned: bigint, fills: Iterable<CostFill>): Cost | null {
  let held = 0n
  /** In parts of a cent, for `bought` shares. Some may be sold since. */
  let cost = 0n
  let bought = 0n
  for (const { side, quantity, amount } of fills) {
    if (side === 'sell') {
      held -= quantity
      if (held < 0n) return null
      continue
    }
    const left = held === 0n ? 0n : divide(cost * held, bought, 'half-up')
    held += quantity
    cost = left + amount * PARTS
    bought = held
  }
  if (held === 0n || held !== owned) return null
  return {
    total: divide(cost * held, bought * PARTS, 'half-up'),
    averagePrice: divide(cost * TO_PRICE, bought * PARTS, 'half-up'),
  }
}
