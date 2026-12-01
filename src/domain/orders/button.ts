import type { InstrumentSymbol } from '../money/assets'
import { formatMoney } from '../money/format'
import {
  checkOrderSize,
  MAX_LIMIT_PRICE,
  MAX_LIMIT_PRICE_TEXT,
  MAX_ORDER_QUANTITY,
  MIN_ORDER_QUANTITY,
} from './limits'
import type { OrderSide, OrderType } from './order'

/**
 * The button that places an order has one state at a time, worked out
 * from everything that can stand in the way of the order. The label,
 * whether it can be pressed and the sentence under it all come from
 * that one state, so they cannot disagree: there is never a live button
 * next to a reason for it being off, or a dead one with no reason.
 *
 * The order of the list is the order the rules are checked in. When
 * several things stand in the way, the person is told the first.
 */
export const ORDER_BUTTON_STATES = [
  /** A request to place the order is on its way. */
  'submitting',
  /** Whether the account may trade is not known yet. */
  'checking',
  /** The account may not trade. */
  'not_eligible',
  /** The price or the balance failed to load. The person can ask again. */
  'load_failed',
  /** The price or the balance has not arrived. */
  'loading',
  /** No quantity yet. */
  'enter_quantity',
  /** A limit order with no price yet. */
  'enter_price',
  /** A limit price above the highest the product takes. */
  'limit_price_too_high',
  /** Less than the smallest order. */
  'below_minimum',
  /** More than the largest order. */
  'above_maximum',
  /** A buy that needs more dollars than are free. */
  'insufficient_funds',
  /** A sell of more shares than are free. */
  'insufficient_shares',
  /** Nothing stands in the way. */
  'ready',
] as const
export type OrderButtonState = (typeof ORDER_BUTTON_STATES)[number]

/** Everything the button's state depends on. */
export interface OrderButtonFacts {
  side: OrderSide
  type: OrderType
  /**
   * Whether the customer may trade: the answer of the capabilities
   * route. Null while it is not known, which is not a yes.
   */
  mayTrade: boolean | null
  /**
   * Whether the price or the balances failed to load, with nothing to
   * show. A wait that will not end is not "loading".
   */
  loadFailed: boolean
  /** Whether the price and the balances the form reads have arrived. */
  loaded: boolean
  /** The quantity entered, in share units. Null for an empty field. */
  quantity: bigint | null
  /** The limit price entered, at the price scale. Null when there is none. */
  limitPrice: bigint | null
  /**
   * What the order sets aside: cents for a buy, share units for a
   * sell. Null while it cannot be worked out.
   */
  needed: bigint | null
  /** What the customer has free of the same thing. Null until loaded. */
  available: bigint | null
  /** A request to place this order has been sent and not answered. */
  submitting: boolean
}

/** The one state of the button, from the facts. */
export function orderButtonState(facts: OrderButtonFacts): OrderButtonState {
  if (facts.submitting) return 'submitting'
  if (facts.mayTrade === null) return 'checking'
  if (!facts.mayTrade) return 'not_eligible'
  if (facts.loadFailed) return 'load_failed'
  if (!facts.loaded) return 'loading'
  if (facts.quantity === null || facts.quantity <= 0n) return 'enter_quantity'
  if (
    facts.type === 'limit' &&
    (facts.limitPrice === null || facts.limitPrice <= 0n)
  ) {
    return 'enter_price'
  }
  if (
    facts.type === 'limit' &&
    facts.limitPrice !== null &&
    facts.limitPrice > MAX_LIMIT_PRICE
  ) {
    return 'limit_price_too_high'
  }
  const size = checkOrderSize(facts.quantity)
  if (size !== 'ok') return size
  // Closed while either side of the comparison is missing
  if (facts.needed === null || facts.available === null) return 'loading'
  if (facts.needed > facts.available) {
    return facts.side === 'buy' ? 'insufficient_funds' : 'insufficient_shares'
  }
  return 'ready'
}

/** What the button shows in one state. */
export interface OrderButtonView {
  state: OrderButtonState
  label: string
  /** Why it cannot be pressed. Null only when it can. */
  reason: string | null
  disabled: boolean
  /** Whether to show a spinner: work is under way. */
  busy: boolean
}

export interface OrderButtonContext {
  side: OrderSide
  symbol: InstrumentSymbol
  /**
   * Why the account may not trade, in the words of the eligibility
   * rules. Used for `not_eligible`, with a plain sentence when absent.
   */
  ineligibleMessage?: string | null
}

/** The label, the reason and the rest for one state of the button. */
export function orderButtonView(
  state: OrderButtonState,
  context: OrderButtonContext
): OrderButtonView {
  const { side, symbol } = context
  const action = `${side === 'buy' ? 'Buy' : 'Sell'} ${symbol}`
  const off = (label: string, reason: string, busy = false) => ({
    state,
    label,
    reason,
    disabled: true,
    busy,
  })

  switch (state) {
    case 'submitting':
      return off('Placing order', 'Your order is on its way to us.', true)
    case 'checking':
      return off(action, 'Checking what your account can do.', true)
    case 'not_eligible':
      return off(
        action,
        context.ineligibleMessage || 'Your account cannot trade right now.'
      )
    case 'load_failed':
      return off(action, 'The price or your balance did not load.')
    case 'loading':
      return off(action, 'Loading the price and your balance.', true)
    case 'enter_quantity':
      return off('Enter a quantity', 'Say how many shares.')
    case 'enter_price':
      return off('Enter a limit price', 'A limit order needs your price.')
    case 'limit_price_too_high':
      return off(
        action,
        `The highest limit price is ${MAX_LIMIT_PRICE_TEXT} a share.`
      )
    case 'below_minimum':
      return off(
        action,
        `The smallest order is ${formatMoney(MIN_ORDER_QUANTITY, symbol)}.`
      )
    case 'above_maximum':
      return off(
        action,
        `The largest order is ${formatMoney(MAX_ORDER_QUANTITY, symbol)}.`
      )
    case 'insufficient_funds':
      return off(action, 'You do not have enough dollars for this order.')
    case 'insufficient_shares':
      return off(action, `You do not have that many ${symbol} shares to sell.`)
    case 'ready':
      return {
        state,
        label: action,
        reason: null,
        disabled: false,
        busy: false,
      }
  }
}
