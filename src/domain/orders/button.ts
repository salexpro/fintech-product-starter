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
 * The form that places an order has one state at a time, worked out from
 * everything that can stand in the way of the order. What its button
 * says, whether it can be pressed, and what is wrong with a field all come
 * from that one state, so they cannot disagree.
 *
 * What a person typed never turns the button off. It stays on, and a
 * press says what is wrong under the field it is about. Only what they
 * cannot change there turns it off, with the reason: an account that may
 * not trade, or a price that did not load.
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

/** The fields of the form that can stand in the way. */
export type OrderField = 'quantity' | 'limitPrice'

/** What the button shows in one state. */
export interface OrderButtonView {
  state: OrderButtonState
  /** "Buy 2 ACME" once that can be placed, and "Buy ACME" before. */
  label: string
  /** Why the button is off, which is never what was typed. Null when it is on. */
  reason: string | null
  disabled: boolean
  /** Whether work is under way that the person can only wait for. */
  busy: boolean
  /**
   * What is wrong with the fields. The button is on all the same, and a
   * press says this under each of them.
   */
  problems: Partial<Record<OrderField, string>>
}

export interface OrderButtonContext {
  side: OrderSide
  symbol: InstrumentSymbol
  /** The quantity entered, in share units. */
  quantity: bigint | null
  /** Whether a limit order has no price yet. Said with a missing quantity. */
  needsPrice?: boolean
  /**
   * Why the account may not trade, in the words of the eligibility
   * rules. Used for `not_eligible`, with a plain sentence when absent.
   */
  ineligibleMessage?: string | null
  /**
   * What to say of a quantity past a cap of this deployment's own, such as
   * the demo's. It takes the place of the product's limit and of what
   * comes after it.
   */
  overCap?: string | null
}

const PRICE_MISSING = 'Enter your price.'

/** The label, the reason and the rest for one state of the button. */
export function orderButtonView(
  state: OrderButtonState,
  context: OrderButtonContext
): OrderButtonView {
  const { side, symbol, quantity } = context
  const verb = side === 'buy' ? 'Buy' : 'Sell'
  const on = (problems: OrderButtonView['problems'] = {}) => ({
    state,
    label: `${verb} ${symbol}`,
    reason: null,
    disabled: false,
    busy: false,
    problems,
  })
  const off = (reason: string, busy = false) => ({
    ...on(),
    reason,
    disabled: true,
    busy,
  })

  const isAboutSize =
    state === 'above_maximum' ||
    state === 'insufficient_funds' ||
    state === 'insufficient_shares' ||
    state === 'ready'
  if (context.overCap && isAboutSize) return on({ quantity: context.overCap })

  switch (state) {
    case 'checking':
      return off('Checking what your account can do.', true)
    case 'not_eligible':
      return off(
        context.ineligibleMessage || 'Your account cannot trade right now.'
      )
    case 'load_failed':
      return off('The price or your balance did not load.')
    case 'loading':
      return off('Loading the price and your balance.', true)
    case 'enter_quantity':
      return on({
        quantity: 'Enter how many shares.',
        ...(context.needsPrice && { limitPrice: PRICE_MISSING }),
      })
    case 'enter_price':
      return on({ limitPrice: PRICE_MISSING })
    case 'limit_price_too_high':
      return on({
        limitPrice: `The highest limit price is ${MAX_LIMIT_PRICE_TEXT} a share.`,
      })
    case 'below_minimum':
      return on({
        quantity: `The smallest order is ${formatMoney(MIN_ORDER_QUANTITY, symbol)}.`,
      })
    case 'above_maximum':
      return on({
        quantity: `The largest order is ${formatMoney(MAX_ORDER_QUANTITY, symbol)}.`,
      })
    case 'insufficient_funds':
      return on({ quantity: 'You do not have enough dollars for this order.' })
    case 'insufficient_shares':
      return on({
        quantity: `You do not have that many ${symbol} shares to sell.`,
      })
    case 'submitting':
    case 'ready': {
      const view = { ...on(), busy: state === 'submitting' }
      return quantity === null
        ? view
        : { ...view, label: `${verb} ${formatMoney(quantity, symbol)}` }
    }
  }
}
