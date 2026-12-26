import 'server-only'

import { z } from 'zod'

import { PRICE_SCALE, SHARE_SCALE } from '~domain/money/assets'
import { formatDecimal, MoneyError, parseDecimal } from '~domain/money/decimal'
import {
  checkOrderSize,
  isLimitPriceInRange,
  MAX_LIMIT_PRICE_TEXT,
  MAX_ORDER_QUANTITY,
  MIN_ORDER_QUANTITY,
} from '~domain/orders/limits'
import {
  ORDER_DISPLAY_STATES,
  ORDER_ERROR_CODES,
  ORDER_GROUPS,
  ORDER_SIDES,
  ORDER_STATES,
  ORDER_TYPES,
} from '~domain/orders/order'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'
import { instrumentSymbolSchema, priceUnavailableProblem } from './market'
import {
  customerRequiredProblem,
  decimalAmountSchema,
  ineligibleProblems,
  pageLimit,
  timelineEntrySchema,
  versionSchema,
} from './shared'

/** A decimal with no trailing zeros, for a message: 0.01, 1000. */
const plain = (units: bigint, scale: number) =>
  formatDecimal(units, scale).replace(/\.?0+$/, '')

/** A decimal string read as minor units, with a check of the value. */
function decimalInput(
  scale: number,
  check: (units: bigint) => string | null,
  meta: { description: string; example: string }
) {
  return z
    .string()
    .meta(meta)
    .transform((text, ctx) => {
      try {
        const units = parseDecimal(text, scale)
        const problem = check(units)
        if (problem === null) return units
        ctx.addIssue({ code: 'custom', message: problem })
      } catch (error) {
        if (!(error instanceof MoneyError)) throw error
        ctx.addIssue({ code: 'custom', message: error.message })
      }
      return z.NEVER
    })
}

const quantityInputSchema = decimalInput(
  SHARE_SCALE,
  (units) => {
    switch (checkOrderSize(units)) {
      case 'below_minimum':
        return `The smallest order is ${plain(MIN_ORDER_QUANTITY, SHARE_SCALE)} shares`
      case 'above_maximum':
        return `The largest order is ${plain(MAX_ORDER_QUANTITY, SHARE_SCALE)} shares`
      case 'ok':
        return null
    }
  },
  {
    description: `How many shares, as a decimal string with at most ${SHARE_SCALE} decimals. From ${plain(MIN_ORDER_QUANTITY, SHARE_SCALE)} to ${plain(MAX_ORDER_QUANTITY, SHARE_SCALE)}.`,
    example: '2.5',
  }
)

const limitPriceInputSchema = decimalInput(
  PRICE_SCALE,
  (units) =>
    isLimitPriceInRange(units)
      ? null
      : `A limit price is more than zero and at most ${MAX_LIMIT_PRICE_TEXT}`,
  {
    description: `The worst price per share the order may fill at, in dollars with at most ${PRICE_SCALE} decimals. For a limit order, and only for one.`,
    example: '125.50',
  }
)

export const orderSideSchema = z.enum(ORDER_SIDES).meta({ id: 'OrderSide' })

export const orderTypeSchema = z.enum(ORDER_TYPES).meta({
  id: 'OrderType',
  description:
    '`market` fills at the price of the moment, within a buffer. `limit` fills at its own price or better, and ends after a day.',
})

export const orderStateSchema = z.enum(ORDER_STATES).meta({
  id: 'OrderState',
  description:
    'Where the order is in its flow. `filled`, `cancelled`, `rejected` and `expired` are final.',
})

export const orderGroupSchema = z.enum(ORDER_GROUPS).meta({
  id: 'OrderGroup',
  description:
    '`open`: still working. `done`: filled in full. `closed`: ended without filling all of it.',
})

export const orderDisplayStateSchema = z.enum(ORDER_DISPLAY_STATES).meta({
  id: 'OrderDisplayState',
  description:
    'What to tell the customer. `cancelling` is an open order whose cancel the broker has not answered yet.',
})

export const orderSchema = z
  .object({
    id: z.uuid(),
    symbol: instrumentSymbolSchema,
    side: orderSideSchema,
    type: orderTypeSchema,
    quantity: decimalAmountSchema.meta({ description: 'Shares asked for.' }),
    filledQuantity: decimalAmountSchema.meta({
      description: 'Shares filled so far.',
    }),
    limitPrice: decimalAmountSchema.nullable().meta({
      description: 'The price of a limit order. Null for a market order.',
    }),
    quotePrice: decimalAmountSchema.meta({
      description: 'The price when the order was placed.',
    }),
    worstPrice: decimalAmountSchema.meta({
      description:
        'The worst price the order may fill at: its limit, or the quote moved by the buffer of a market order.',
    }),
    lockedAmount: decimalAmountSchema.meta({
      description:
        'Dollars a buy set aside when it was placed: its cost at the worst price. "0.00" for a sell, which sets its shares aside.',
    }),
    filledAmount: decimalAmountSchema.meta({
      description:
        'Dollars the fills cost (buy) or paid (sell), rounded against the customer by less than a cent.',
    }),
    state: orderStateSchema,
    displayState: orderDisplayStateSchema,
    group: orderGroupSchema,
    reasonCode: z.string().nullable().meta({
      description: 'Why it ended without filling, as a stable code.',
    }),
    reason: z.string().nullable().meta({
      description: 'The same, in a sentence for the customer.',
    }),
    cancelRequested: z.boolean(),
    expiresAt: z.iso.datetime().nullable().meta({
      description: 'When a limit order ends if it has not filled.',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: versionSchema,
  })
  .meta({ id: 'Order' })

export const orderFillSchema = z
  .object({
    id: z.uuid(),
    quantity: decimalAmountSchema.meta({ description: 'Shares.' }),
    price: decimalAmountSchema.meta({ description: 'Dollars per share.' }),
    amount: decimalAmountSchema.meta({
      description: 'Dollars this fill cost (buy) or paid (sell).',
    }),
    executedAt: z.iso.datetime(),
  })
  .meta({ id: 'OrderFill' })

export const placeOrderContract = defineContract({
  operationId: 'placeOrder',
  method: 'POST',
  path: '/api/v1/orders',
  summary: 'Buy or sell shares',
  description:
    'Places an order and sets aside what it needs: the dollars of a buy at its worst price, or the shares of a sell. The order is `created` when this answers, and moves on in the background. It is open until the broker reports a fill, so poll the order to learn how it ends.',
  tag: 'Trading',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: 'order',
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    body: z
      .object({
        symbol: instrumentSymbolSchema,
        side: orderSideSchema,
        type: orderTypeSchema,
        quantity: quantityInputSchema,
        limitPrice: limitPriceInputSchema.nullable().optional(),
      })
      .superRefine((order, ctx) => {
        const hasPrice =
          order.limitPrice !== null && order.limitPrice !== undefined
        if (order.type === 'limit' && !hasPrice) {
          ctx.addIssue({
            code: 'custom',
            path: ['limitPrice'],
            message: 'A limit order needs a limit price',
          })
        }
        if (order.type === 'market' && hasPrice) {
          ctx.addIssue({
            code: 'custom',
            path: ['limitPrice'],
            message: 'A market order takes no limit price',
          })
        }
      }),
  },
  responses: {
    201: {
      description: 'The order was placed, and what it needs is set aside.',
      body: z.object({ order: orderSchema }),
    },
  },
  problems: [
    customerRequiredProblem,
    ...ineligibleProblems('trade'),
    {
      status: 409,
      code: ORDER_ERROR_CODES.insufficient_funds,
      description: 'A buy needs more dollars than the customer has available.',
    },
    {
      status: 409,
      code: ORDER_ERROR_CODES.insufficient_shares,
      description: 'A sell is for more shares than the customer has available.',
    },
    priceUnavailableProblem,
  ],
})

export const listOrdersContract = defineContract({
  operationId: 'listOrders',
  method: 'GET',
  path: '/api/v1/orders',
  summary: 'The orders of the customer, newest first',
  description:
    'A page of orders and the cursor of the next page. Filter by group to see the open ones, the filled ones or the ones that ended without filling, and by symbol to see those of one instrument.',
  tag: 'Trading',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {
    query: z.object({
      group: orderGroupSchema.optional(),
      symbol: instrumentSymbolSchema.optional(),
      cursor: z.string().min(1).max(200).optional().meta({
        description: 'The `nextCursor` of the page before.',
      }),
      limit: pageLimit({ max: 100, fallback: 20 }).meta({
        description: 'Orders per page, up to 100. 20 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'A page of orders.',
      body: z.object({
        orders: z.array(orderSchema),
        nextCursor: z.string().nullable().meta({
          description: 'Where the next page starts. Null on the last page.',
        }),
      }),
    },
  },
  problems: [customerRequiredProblem],
})

export const getOrderContract = defineContract({
  operationId: 'getOrder',
  method: 'GET',
  path: '/api/v1/orders/{orderId}',
  summary: 'One order, with its fills and its timeline',
  description:
    'Poll this while the order is open. It also moves waiting work along, so an order someone is watching keeps moving.',
  tag: 'Trading',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 240, windowSeconds: 60 },
  request: {
    params: z.object({ orderId: z.uuid() }),
  },
  responses: {
    200: {
      description: 'The order.',
      body: z.object({
        order: orderSchema,
        fills: z.array(orderFillSchema),
        timeline: z.array(timelineEntrySchema),
      }),
    },
  },
  problems: [
    customerRequiredProblem,
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'The customer has no order with this id.',
    },
  ],
})

export const cancelOrderContract = defineContract({
  operationId: 'cancelOrder',
  method: 'POST',
  path: '/api/v1/orders/{orderId}/cancel',
  summary: 'Ask to stop an open order',
  description:
    'Notes the request and asks the broker. The broker may fill the order first, so the order shows as `cancelling` until it answers. Then it ends cancelled, with what was not filled given back, or filled. Asking again changes nothing.',
  tag: 'Trading',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: z.object({ orderId: z.uuid() }),
  },
  responses: {
    202: {
      description: 'The cancel was asked for.',
      body: z.object({ order: orderSchema }),
    },
  },
  problems: [
    customerRequiredProblem,
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'The customer has no order with this id.',
    },
    {
      status: 409,
      code: ORDER_ERROR_CODES.not_open,
      description: 'The order has already ended.',
    },
  ],
})
