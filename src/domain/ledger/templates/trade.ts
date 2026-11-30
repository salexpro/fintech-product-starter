import { getInstrument, type InstrumentSymbol } from '../../money/assets'
import { customerAccountCode, PLATFORM_ACCOUNTS } from '../accounts'
import { credit, debit, type Entry } from '../journal'
import { defineTemplate } from './template'

/**
 * Buying and selling shares.
 *
 * An order locks what it could spend: dollars for a buy, shares for a
 * sell. Each fill then moves the filled part, and whatever is left when
 * the order ends is released. A fill's dollar amount is worked out by
 * the order flow, from the running total of the order's fills rounded
 * once (fillAmountFor in orders/fills.ts), and can be zero: a fill
 * whose part an earlier round-up already paid for, or a sell worth
 * less than a cent. Such a fill moves its shares and no dollars.
 *
 * Fills book the dollars against plat:clearing, the running amount the
 * broker and the platform owe each other, and the shares against
 * plat:broker, where they are held.
 */
const broker = PLATFORM_ACCOUNTS.broker.code
const clearing = PLATFORM_ACCOUNTS.clearing.code

export interface BuyLockInput {
  orderId: string
  customerId: string
  /** Cents to set aside: the most the order can cost. */
  amount: bigint
}

export interface SellLockInput {
  orderId: string
  customerId: string
  symbol: InstrumentSymbol
  /** Shares to set aside, in minor units. */
  quantity: bigint
}

export interface FillInput {
  fillId: string
  customerId: string
  symbol: InstrumentSymbol
  /** Shares filled, in minor units. */
  quantity: bigint
  /**
   * Cents the fill costs (buy) or pays (sell), from fillAmountFor.
   * Zero or more.
   */
  amount: bigint
}

/** The dollar legs of a fill, or none for a fill worth no cents. */
const dollarsUnlessZero = (amount: bigint, legs: () => Entry[]): Entry[] =>
  amount === 0n ? [] : legs()

/** A buy order was accepted: the dollars it may spend are locked. */
export const buyLocked = defineTemplate(
  'trade.buy.locked',
  ({ orderId, customerId, amount }: BuyLockInput) => {
    const customer = customerAccountCode(customerId)
    return {
      reference: orderId,
      entries: [
        debit(customer, 'USD', 'available', amount),
        credit(customer, 'USD', 'locked', amount),
      ],
    }
  }
)

/** Part of a buy order filled: locked dollars become shares. */
export const buyFilled = defineTemplate(
  'trade.buy.filled',
  ({ fillId, customerId, symbol, quantity, amount }: FillInput) => {
    const instrument = getInstrument(symbol)
    const customer = customerAccountCode(customerId)
    return {
      reference: fillId,
      entries: [
        ...dollarsUnlessZero(amount, () => [
          debit(customer, 'USD', 'locked', amount),
          credit(clearing, 'USD', 'due', amount),
        ]),
        debit(broker, instrument.baseAsset, 'available', quantity),
        credit(customer, instrument.baseAsset, 'available', quantity),
      ],
    }
  }
)

/** A buy order ended: the dollars it did not spend are free again. */
export const buyReleased = defineTemplate(
  'trade.buy.released',
  ({ orderId, customerId, amount }: BuyLockInput) => {
    const customer = customerAccountCode(customerId)
    return {
      reference: orderId,
      entries: [
        debit(customer, 'USD', 'locked', amount),
        credit(customer, 'USD', 'available', amount),
      ],
    }
  }
)

/** A sell order was accepted: the shares it may sell are locked. */
export const sellLocked = defineTemplate(
  'trade.sell.locked',
  ({ orderId, customerId, symbol, quantity }: SellLockInput) => {
    const { baseAsset } = getInstrument(symbol)
    const customer = customerAccountCode(customerId)
    return {
      reference: orderId,
      entries: [
        debit(customer, baseAsset, 'available', quantity),
        credit(customer, baseAsset, 'locked', quantity),
      ],
    }
  }
)

/** Part of a sell order filled: locked shares become dollars. */
export const sellFilled = defineTemplate(
  'trade.sell.filled',
  ({ fillId, customerId, symbol, quantity, amount }: FillInput) => {
    const instrument = getInstrument(symbol)
    const customer = customerAccountCode(customerId)
    return {
      reference: fillId,
      entries: [
        debit(customer, instrument.baseAsset, 'locked', quantity),
        credit(broker, instrument.baseAsset, 'available', quantity),
        ...dollarsUnlessZero(amount, () => [
          debit(clearing, 'USD', 'due', amount),
          credit(customer, 'USD', 'available', amount),
        ]),
      ],
    }
  }
)

/** A sell order ended: the shares it did not sell are free again. */
export const sellReleased = defineTemplate(
  'trade.sell.released',
  ({ orderId, customerId, symbol, quantity }: SellLockInput) => {
    const { baseAsset } = getInstrument(symbol)
    const customer = customerAccountCode(customerId)
    return {
      reference: orderId,
      entries: [
        debit(customer, baseAsset, 'locked', quantity),
        credit(customer, baseAsset, 'available', quantity),
      ],
    }
  }
)
