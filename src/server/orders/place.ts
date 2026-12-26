import 'server-only'

import type { AuditActorType, AuditTrigger } from '~domain/audit/types'
import { buyLocked, sellLocked } from '~domain/ledger/templates'
import { MARKET_ERROR_CODES } from '~domain/market/quote'
import type { InstrumentSymbol } from '~domain/money/assets'
import {
  buyLockFor,
  checkOrderSize,
  isLimitPriceInRange,
  LIMIT_ORDER_LIFETIME_MS,
  worstPriceFor,
} from '~domain/orders/limits'
import {
  ORDER_ERROR_CODES,
  type OrderSide,
  type OrderType,
} from '~domain/orders/order'
import { writeAudit } from '~server/audit/write'
import { freezesOf } from '~server/customers/standing'
import type { Tx } from '~server/db/client'
import { requestRecordId } from '~server/db/record-id'
import { orders } from '~server/db/schema'
import { InsufficientFundsError } from '~server/ledger/errors'
import { postNew } from '~server/ledger/post'
import { append } from '~server/outbox/append'
import { marketDataProvider } from '~server/providers/marketData'
import { recordTransition } from '~server/transitions/record'

import { OrderRefusedError, ORDER_REFUSAL_COPY } from './errors'
import { ORDER_AGGREGATE, ORDER_EVENTS } from './events'
import type { Order } from './store'

export interface PlaceOrderInput {
  customerId: string
  symbol: InstrumentSymbol
  side: OrderSide
  type: OrderType
  /** Share units. Within MIN_ORDER_QUANTITY and MAX_ORDER_QUANTITY. */
  quantity: bigint
  /** At the price scale. For a limit order, and only for one. */
  limitPrice: bigint | null
  /**
   * The Idempotency-Key of the request that placed it. The order's id
   * is made from it, and it is kept on the row, so a second order under
   * the same key is refused.
   */
  idempotencyKey?: string | null
  /** The app's clock. The quote, the row and the expiry use it. */
  now: Date
  /** Who placed it: the customer through the API, or a script. */
  actor: { type: AuditActorType; id?: string }
  trigger: AuditTrigger
  requestId?: string
}

/**
 * Places an order, in the caller's transaction:
 *
 * 1. Asks the market data provider for the price now.
 * 2. Works out the worst price the order may fill at, and for a buy
 *    the dollars that covers. A market order takes the quote and the
 *    buffer, a limit order its own price.
 * 3. Writes the order in its first state, `created`, with its first
 *    transition, an audit row and the outbox event that hands it to the
 *    broker.
 * 4. Locks those dollars, or the shares of a sell, in the ledger. The
 *    lock is the last write, so nothing can fail after it and leave
 *    money set aside for no order.
 *
 * Nothing is sent to the broker here. The outbox handler does that
 * after the transaction commits, and the caller should kick background
 * work so it happens at once.
 *
 * It throws OrderRefusedError when the customer does not have the
 * dollars or the shares, or when there is no price. All of it is
 * written in a savepoint, so a refusal leaves nothing behind and the
 * transaction is still clean.
 *
 * It throws RangeError for an input the API would never let through,
 * such as a quantity outside the limits.
 */
export async function placeOrder(
  tx: Tx,
  input: PlaceOrderInput
): Promise<Order> {
  const { customerId, symbol, side, type, quantity, now } = input
  const limitPrice = input.limitPrice ?? null

  if (checkOrderSize(quantity) !== 'ok') {
    throw new RangeError('The quantity is outside the order size limits')
  }
  if (
    type === 'limit' &&
    (limitPrice === null || !isLimitPriceInRange(limitPrice))
  ) {
    throw new RangeError('A limit order needs a limit price in range')
  }
  if (type === 'market' && limitPrice !== null) {
    throw new RangeError('A market order has no limit price')
  }

  let quotePrice: bigint
  try {
    quotePrice = (await marketDataProvider.get().quoteOf(symbol, now)).price
  } catch (error) {
    throw new OrderRefusedError(
      MARKET_ERROR_CODES.price_unavailable,
      ORDER_REFUSAL_COPY[MARKET_ERROR_CODES.price_unavailable],
      { cause: error }
    )
  }

  const worstPrice = worstPriceFor({ side, type, quotePrice, limitPrice })
  const lockedAmount =
    side === 'buy' ? buyLockFor({ symbol, quantity, price: worstPrice }) : 0n
  const orderId = requestRecordId('orders', customerId, input.idempotencyKey)

  return tx.transaction(async (savepoint) => {
    const [order] = await savepoint
      .insert(orders)
      .values({
        id: orderId,
        customerId,
        symbol,
        side,
        type,
        quantity,
        limitPrice,
        quotePrice,
        worstPrice,
        state: 'created',
        lockedAmount,
        expiresAt:
          type === 'limit'
            ? new Date(now.getTime() + LIMIT_ORDER_LIFETIME_MS)
            : null,
        idempotencyKey: input.idempotencyKey ?? null,
        customerFreezes: freezesOf(customerId),
        // From the app's clock, to the millisecond: the list pages on it
        createdAt: now,
      })
      .returning()

    await recordTransition(savepoint, {
      aggregateType: ORDER_AGGREGATE,
      aggregateId: order.id,
      from: null,
      to: 'created',
      detail: { symbol, side, type },
      actor: input.actor,
      requestId: input.requestId,
    })
    await writeAudit(savepoint, {
      actor: input.actor,
      trigger: input.trigger,
      requestId: input.requestId,
      action: 'orders.order.placed',
      entity: { type: 'order', id: order.id },
      after: {
        symbol,
        side,
        type,
        quantity,
        limitPrice,
        quotePrice,
        worstPrice,
        lockedAmount,
      },
    })
    await append(savepoint, {
      aggregateType: ORDER_AGGREGATE,
      aggregateId: order.id,
      type: ORDER_EVENTS.created,
      key: 'created',
      payload: { orderId: order.id },
    })

    try {
      await postNew(
        savepoint,
        { type: 'order', id: order.id },
        side === 'buy'
          ? buyLocked({ orderId, customerId, amount: lockedAmount })
          : sellLocked({ orderId, customerId, symbol, quantity })
      )
    } catch (error) {
      if (!(error instanceof InsufficientFundsError)) throw error
      const code =
        side === 'buy'
          ? ORDER_ERROR_CODES.insufficient_funds
          : ORDER_ERROR_CODES.insufficient_shares
      throw new OrderRefusedError(code, ORDER_REFUSAL_COPY[code], {
        cause: error,
      })
    }
    return order
  })
}
