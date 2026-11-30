import 'server-only'

import { MARKET_ERROR_CODES, type MarketErrorCode } from '~domain/market/quote'
import { ORDER_ERROR_CODES, type OrderErrorCode } from '~domain/orders/order'
import { ApiProblem } from '~server/http/problem'

/**
 * An order, or a change to one, that the rules refuse: not enough
 * dollars or shares, an order that is no longer open, no price to size
 * it with. `code` is stable, and a route answers with it.
 *
 * It is a plain error and not an ApiProblem, so code that is not a
 * route, such as the demo seed, can place an order and read the
 * refusal.
 */
export class OrderRefusedError extends Error {
  override name = 'OrderRefusedError'

  constructor(
    readonly code: OrderErrorCode | MarketErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
  }
}

/** What a person is told for each refusal. */
export const ORDER_REFUSAL_COPY = {
  [ORDER_ERROR_CODES.insufficient_funds]:
    'You do not have enough dollars available for this order.',
  [ORDER_ERROR_CODES.insufficient_shares]:
    'You do not have enough shares available for this order.',
  [ORDER_ERROR_CODES.not_open]:
    'This order has already ended, so there is nothing to cancel.',
  [MARKET_ERROR_CODES.price_unavailable]:
    'There is no price for this right now. Try again in a moment.',
} as const satisfies Record<OrderErrorCode | MarketErrorCode, string>

/** The answer a route gives for a refusal. */
export function orderProblemOf(error: OrderRefusedError): ApiProblem {
  if (error.code === MARKET_ERROR_CODES.price_unavailable) {
    return new ApiProblem({
      status: 503,
      code: error.code,
      detail: error.message,
      retryAfterSeconds: 5,
    })
  }
  return new ApiProblem({
    status: 409,
    code: error.code,
    detail: error.message,
  })
}

/** Runs `work`, and answers a refusal as a problem document. */
export async function withOrderProblems<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof OrderRefusedError) throw orderProblemOf(error)
    throw error
  }
}
