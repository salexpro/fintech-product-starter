'use client'

import { z } from 'zod'

import { INSTRUMENTS, type InstrumentSymbol } from '~domain/money/assets'
import { ORDER_STATES, type OrderState } from '~domain/orders/order'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'
import { defineUrlState, type UrlValues } from '~lib/url-state'

export type OpsOrder = components['schemas']['OpsOrder']
export type OpsOrderSummary = components['schemas']['OpsOrderSummary']
export type OrderOpsActionAnswer = components['schemas']['OrderOpsActionAnswer']

type ListQuery = NonNullable<
  paths['/api/ops/v1/orders']['get']['parameters']['query']
>

/** The path of the list, the start of the key of every page of it. */
export const ORDER_LIST_PATH = '/api/ops/v1/orders'

const SYMBOLS = Object.keys(INSTRUMENTS) as [
  InstrumentSymbol,
  ...InstrumentSymbol[],
]

/** An id in full, or nothing. Checked before it reaches the URL. */
const idField = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/)
  .default('')

/**
 * The view of the orders screen, a tab kept in the query string: the
 * stuck orders first, since that is the work. Apart from the filters,
 * so clearing them keeps the tab.
 */
export const orderView = defineUrlState({
  view: z.enum(['stuck', 'all']).default('stuck'),
})

/** The filters of the orders screen, kept in the query string. */
export const orderFilters = defineUrlState({
  state: z.enum(['any', ...ORDER_STATES]).default('any'),
  side: z.enum(['any', 'buy', 'sell']).default('any'),
  symbol: z.enum(['any', ...SYMBOLS]).default('any'),
  /** What the id field holds: an order id or a customer id. */
  find: z.enum(['order', 'customer']).default('order'),
  id: idField,
})

export type OrderFilterValues = UrlValues<(typeof orderFilters)['shape']>
export type OrderView = UrlValues<(typeof orderView)['shape']>['view']

/** The query of the list for the view, the filters and the page shown. */
export function orderListQuery(
  view: OrderView,
  values: OrderFilterValues,
  cursor: string | null
): ListQuery {
  return {
    view,
    ...(values.state === 'any' ? {} : { state: values.state }),
    ...(values.side === 'any' ? {} : { side: values.side }),
    ...(values.symbol === 'any' ? {} : { symbol: values.symbol }),
    ...(values.id === ''
      ? {}
      : values.find === 'customer'
        ? { customerId: values.id }
        : { orderId: values.id }),
    ...(cursor ? { cursor } : {}),
  }
}

/** One page of the list, with its cache key. */
export const orderListQueryOptions = (
  view: OrderView,
  values: OrderFilterValues,
  cursor: string | null
) =>
  $api.queryOptions(
    'get',
    ORDER_LIST_PATH,
    { params: { query: orderListQuery(view, values, cursor) } },
    readPolicy('listOpsOrders')
  )

/** The start of the key of every page of the list, to refresh them all. */
export const orderListsKey = ['get', ORDER_LIST_PATH] as const

/** One order, with its cache key. */
export const opsOrderQueryOptions = (orderId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/orders/{orderId}',
    { params: { path: { orderId } } },
    readPolicy('getOpsOrder')
  )

/** The link to the orders of one customer. */
export const customerOrdersHref = (customerId: string) =>
  `/ops/orders?view=all&find=customer&id=${customerId}`

/** The states of an order, in words for ops. */
export const ORDER_STATE_LABELS: Record<OrderState, string> = {
  created: 'Created',
  submitted: 'At the broker',
  partially_filled: 'Partly filled',
  filled: 'Filled',
  cancelled: 'Cancelled',
  rejected: 'Rejected',
  expired: 'Expired',
}

/** How each state of an order is shown, with a pill of the kit. */
export const ORDER_STATE_PILLS = {
  created: 'pending',
  submitted: 'processing',
  partially_filled: 'processing',
  filled: 'settled',
  cancelled: 'cancelled',
  rejected: 'failed',
  expired: 'cancelled',
} as const satisfies Record<OrderState, string>

export const SIDE_LABELS = { buy: 'Buy', sell: 'Sell' } as const

export const TYPE_LABELS = { market: 'Market', limit: 'Limit' } as const
