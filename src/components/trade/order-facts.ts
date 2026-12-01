import {
  ASSETS,
  PRICE_SCALE,
  SHARE_SCALE,
  type InstrumentSymbol,
} from '~domain/money/assets'
import { formatDecimal, parseDecimal } from '~domain/money/decimal'
import type { OrderButtonFacts } from '~domain/orders/button'
import { buyLockFor, orderNotional, worstPriceFor } from '~domain/orders/limits'
import type { OrderSide, OrderType } from '~domain/orders/order'

/**
 * What the order form knows, turned into the facts the button's state
 * is worked out from, and into the figures it shows. Pure, so every
 * combination can be tested without a browser.
 *
 * Every amount stays a bigint or a decimal string. The figures shown
 * are estimates for a market order: the server prices the order again
 * when it is placed, and the broker fills it at the price of that
 * moment.
 */

/** The form as the person filled it in. Fields hold decimal strings. */
export interface OrderFormValues {
  side: OrderSide
  type: OrderType
  /** Shares, as typed. May be empty or end in a point. */
  quantity: string
  /** Dollars per share, as typed. Only read for a limit order. */
  limitPrice: string
}

/** A typed decimal as minor units, or null when it is empty or not one. */
export function readDecimal(text: string, scale: number): bigint | null {
  const finished = text.endsWith('.') ? text.slice(0, -1) : text
  if (finished === '') return null
  try {
    return parseDecimal(finished, scale)
  } catch {
    return null
  }
}

/** The balances the form needs, as the API sends them. */
export interface FormBalance {
  asset: { code: string }
  available: string
}

export interface OrderFormContext {
  symbol: InstrumentSymbol
  /** The quote, at the price scale. Null until it has arrived. */
  quotePrice: bigint | null
  /** The customer's balances. Null until they have arrived. */
  balances: readonly FormBalance[] | null
  /** Whether the customer may trade. Null while it is not known. */
  mayTrade: boolean | null
  /** The price or the balances failed to load, with nothing to show. */
  loadFailed?: boolean
  /** A request to place an order is on its way. */
  submitting: boolean
}

/** What the form shows under the fields, as decimal strings. */
export interface OrderEstimate {
  /** The price the estimate uses, at the price scale. */
  price: string | null
  /** What the order would cost or pay at that price, in dollars. */
  amount: string | null
  /** The dollars a buy sets aside, which is more for a market buy. */
  setAside: string | null
}

const cents = (units: bigint) => formatDecimal(units, ASSETS.USD.scale)

function availableOf(
  balances: readonly FormBalance[],
  code: string,
  scale: number
): bigint {
  const row = balances.find((balance) => balance.asset.code === code)
  // An asset the customer never held is not listed: they have none
  return row ? (readDecimal(row.available, scale) ?? 0n) : 0n
}

/** The facts for the button, from the form and what has loaded. */
export function orderFacts(
  values: OrderFormValues,
  context: OrderFormContext
): OrderButtonFacts {
  const { side, type } = values
  const { symbol, quotePrice, balances } = context
  const quantity = readDecimal(values.quantity, SHARE_SCALE)
  const limitPrice =
    type === 'limit' ? readDecimal(values.limitPrice, PRICE_SCALE) : null

  let needed: bigint | null = null
  if (quantity !== null && quantity > 0n) {
    if (side === 'sell') {
      needed = quantity
    } else if (type === 'limit') {
      needed =
        limitPrice !== null && limitPrice > 0n
          ? buyLockFor({ symbol, quantity, price: limitPrice })
          : null
    } else if (quotePrice !== null) {
      const worst = worstPriceFor({ side, type, quotePrice, limitPrice: null })
      needed = buyLockFor({ symbol, quantity, price: worst })
    }
  }

  let available: bigint | null = null
  if (balances !== null) {
    available =
      side === 'buy'
        ? availableOf(balances, 'USD', ASSETS.USD.scale)
        : availableOf(balances, symbol, SHARE_SCALE)
  }

  return {
    side,
    type,
    mayTrade: context.mayTrade,
    loadFailed: context.loadFailed ?? false,
    loaded: quotePrice !== null && balances !== null,
    quantity,
    limitPrice,
    needed,
    available,
    submitting: context.submitting,
  }
}

/** The figures under the fields. Null parts are not known yet. */
export function orderEstimate(
  values: OrderFormValues,
  context: Pick<OrderFormContext, 'symbol' | 'quotePrice'>
): OrderEstimate {
  const { side, type } = values
  const { symbol, quotePrice } = context
  const quantity = readDecimal(values.quantity, SHARE_SCALE)
  const price =
    type === 'limit' ? readDecimal(values.limitPrice, PRICE_SCALE) : quotePrice
  if (quantity === null || quantity <= 0n || price === null || price <= 0n) {
    return {
      price: price === null ? null : formatDecimal(price, PRICE_SCALE),
      amount: null,
      setAside: null,
    }
  }
  const amount = orderNotional(side, { symbol, quantity, price })
  let setAside: bigint | null = null
  if (side === 'buy') {
    setAside =
      type === 'limit'
        ? buyLockFor({ symbol, quantity, price })
        : buyLockFor({
            symbol,
            quantity,
            price: worstPriceFor({
              side,
              type,
              quotePrice: price,
              limitPrice: null,
            }),
          })
  }
  return {
    price: formatDecimal(price, PRICE_SCALE),
    amount: cents(amount),
    setAside: setAside === null ? null : cents(setAside),
  }
}

/** The body of the request that places the order. */
export function orderRequestOf(
  symbol: InstrumentSymbol,
  values: OrderFormValues
) {
  const quantity = values.quantity.endsWith('.')
    ? values.quantity.slice(0, -1)
    : values.quantity
  const limitPrice = values.limitPrice.endsWith('.')
    ? values.limitPrice.slice(0, -1)
    : values.limitPrice
  return {
    symbol,
    side: values.side,
    type: values.type,
    quantity,
    ...(values.type === 'limit' ? { limitPrice } : {}),
  }
}
