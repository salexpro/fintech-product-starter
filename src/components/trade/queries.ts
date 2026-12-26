'use client'

import { keepPreviousData } from '@tanstack/react-query'

import type { ChartRange } from '~domain/market/history'
import { isOrderFinal, isOrderState } from '~domain/orders/order'
import { PRICE_BUCKET_MS } from '~domain/market/walk'
import type { InstrumentSymbol } from '~domain/money/assets'
import { $api, api } from '~lib/api/client'
import { pollInterval, stopOnClientError } from '~lib/api/polling'
import { readPolicy } from '~lib/api/query-policy'

import { OPEN_ORDERS } from './share-chart'
import type { ApiOrder, ApiOrderGroup } from './types'

interface OrdersPage {
  orders: ApiOrder[]
  nextCursor: string | null
}

/** How often a price on screen is asked for again: once per price. */
export const PRICE_REFRESH_MS = PRICE_BUCKET_MS

/** How often a chart asks for its past again: for its newest whole step. */
const HISTORY_REFRESH_MS = 60_000

/** How often the page of a share looks at its open orders. */
const OPEN_ORDERS_REFRESH_MS = 10_000

/**
 * When to ask for a price again: once per price, until an answer that
 * asking again will not change, such as an unknown symbol.
 */
export function quoteRefetchInterval(query: {
  state: { error: unknown }
}): number | false {
  return stopOnClientError(query.state.error) ? false : PRICE_REFRESH_MS
}

/** What the interval of one order is worked out from. */
interface OrderAnswer {
  order: { state: string; createdAt: string }
  timeline: readonly { at: string }[]
}

/**
 * When to ask for an order again (pollInterval): never once it is final
 * or after a 4xx, and from 2 to 60 seconds with the time since it last
 * moved. A move is a step of its timeline, not a write to its row: the
 * sweeper touches the row of an open order every minute.
 */
export function orderRefetchInterval(
  query: { state: { data?: OrderAnswer; error: unknown } },
  now: number = Date.now()
): number | false {
  const { data, error } = query.state
  if (stopOnClientError(error)) return false
  const state = data?.order.state
  return pollInterval({
    isFinal: isOrderState(state) && isOrderFinal(state),
    lastChangedAt: data?.timeline.at(-1)?.at ?? data?.order.createdAt,
    now,
  })
}

export const instrumentsQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/instruments',
  {},
  {
    ...readPolicy('listInstruments'),
    staleTime: 0,
    refetchInterval: quoteRefetchInterval,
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
      refetchInterval: quoteRefetchInterval,
    }
  )
}

/**
 * What an instrument cost over a range. Its last point is as old as the
 * answer, so a chart ends it at the quote (chartPoints in share-chart.ts).
 */
export function priceHistoryQueryOptions(
  symbol: InstrumentSymbol,
  range: ChartRange
) {
  return $api.queryOptions(
    'get',
    '/api/v1/instruments/{symbol}/history',
    { params: { path: { symbol }, query: { range } } },
    {
      ...readPolicy('getPriceHistory'),
      // The line on screen stays while another range loads
      placeholderData: keepPreviousData,
      refetchInterval: ({ state }) =>
        stopOnClientError(state.error) ? false : HISTORY_REFRESH_MS,
    }
  )
}

/** The orders of one instrument that are still working. */
export function openOrdersQueryOptions(symbol: InstrumentSymbol) {
  return $api.queryOptions(
    'get',
    '/api/v1/orders',
    { params: { query: { group: 'open', symbol, limit: OPEN_ORDERS } } },
    {
      ...readPolicy('listOrders'),
      refetchInterval: ({ state }) =>
        stopOnClientError(state.error) || !state.data?.orders.length
          ? false
          : OPEN_ORDERS_REFRESH_MS,
    }
  )
}

/**
 * One order. It is asked for again, more slowly the longer it has not
 * moved, until it is final, and then never again: a final order does
 * not change (orderRefetchInterval).
 */
export function orderQueryOptions(orderId: string) {
  return $api.queryOptions(
    'get',
    '/api/v1/orders/{orderId}',
    { params: { path: { orderId } } },
    {
      ...readPolicy('getOrder'),
      staleTime: 0,
      refetchInterval: (query) => orderRefetchInterval(query),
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
