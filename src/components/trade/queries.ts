'use client'

import { isOrderFinal, isOrderState } from '~domain/orders/order'
import { PRICE_BUCKET_MS } from '~domain/market/walk'
import type { InstrumentSymbol } from '~domain/money/assets'
import { $api, api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'

import type { ApiOrder, ApiOrderGroup } from './types'

interface OrdersPage {
  orders: ApiOrder[]
  nextCursor: string | null
}

/** How often a price on screen is asked for again: once per price. */
export const PRICE_REFRESH_MS = PRICE_BUCKET_MS

/** How often an open order is asked for while someone looks at it. */
export const ORDER_REFRESH_MS = 2_000

export const instrumentsQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/instruments',
  {},
  {
    ...readPolicy('listInstruments'),
    staleTime: 0,
    refetchInterval: PRICE_REFRESH_MS,
  }
)

export function quoteQueryOptions(symbol: InstrumentSymbol) {
  return $api.queryOptions(
    'get',
    '/api/v1/instruments/{symbol}/quote',
    { params: { path: { symbol } } },
    {
      ...readPolicy('getQuote'),
      staleTime: 0,
      refetchInterval: PRICE_REFRESH_MS,
    }
  )
}

/**
 * One order. It is asked for again every two seconds until it is
 * final, and then never again: a final order does not change.
 */
export function orderQueryOptions(orderId: string) {
  return $api.queryOptions(
    'get',
    '/api/v1/orders/{orderId}',
    { params: { path: { orderId } } },
    {
      ...readPolicy('getOrder'),
      staleTime: 0,
      refetchInterval: (query) => {
        const state = query.state.data?.order.state
        return isOrderState(state) && isOrderFinal(state)
          ? false
          : ORDER_REFRESH_MS
      },
    }
  )
}

/** The key every list of orders starts with, to refresh them all at once. */
export const ORDERS_LIST_KEY = ['orders', 'list'] as const

/** A list of orders, a page at a time, newest first. */
export function ordersListQueryOptions(group: ApiOrderGroup | 'all') {
  return {
    queryKey: [...ORDERS_LIST_KEY, group] as const,
    initialPageParam: null as string | null,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | null
    }): Promise<OrdersPage> => {
      const { data } = await api.GET('/api/v1/orders', {
        params: {
          query: {
            ...(group === 'all' ? {} : { group }),
            ...(pageParam ? { cursor: pageParam } : {}),
          },
        },
      })
      // The client throws for every failure, so a page is always there
      if (!data) throw new Error('The orders response had no body')
      return data
    },
    getNextPageParam: (page: OrdersPage) => page.nextCursor,
    ...readPolicy('listOrders'),
  }
}
