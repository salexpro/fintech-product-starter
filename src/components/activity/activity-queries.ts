'use client'

import type { ApiOrder } from '~components/trade/types'
import type { ApiConversion } from '~components/convert/types'
import type { ApiTransfer } from '~components/transfers/transfer-queries'
import { isConversionFinal } from '~domain/conversions/conversion'
import { isOrderFinal } from '~domain/orders/order'
import { $api } from '~lib/api/client'
import { pollInterval, stopOnClientError } from '~lib/api/polling'
import { readPolicy } from '~lib/api/query-policy'

import { LATEST } from './latest'

const firstOnes = { params: { query: { limit: LATEST } } }

/** While the newest of these still moves, the list asks again for it. */
function refetchWhile(
  moving: string | undefined,
  error: unknown
): number | false {
  if (moving === undefined || stopOnClientError(error)) return false
  return pollInterval({
    isFinal: false,
    lastChangedAt: moving,
    now: Date.now(),
  })
}

const newestOf = (times: string[]) =>
  times.length === 0 ? undefined : times.reduce((a, b) => (a > b ? a : b))

const movingTransfer = (rows: readonly ApiTransfer[] = []) =>
  newestOf(rows.filter((row) => !row.final).map((row) => row.createdAt))

const movingOrder = (rows: readonly ApiOrder[] = []) =>
  newestOf(
    rows.filter((row) => !isOrderFinal(row.state)).map((row) => row.createdAt)
  )

const movingConversion = (rows: readonly ApiConversion[] = []) =>
  newestOf(
    rows
      .filter((row) => !isConversionFinal(row.state))
      .map((row) => row.createdAt)
  )

export const latestTransfersQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/transfers',
  firstOnes,
  {
    ...readPolicy('listTransfers'),
    refetchInterval: ({ state }) =>
      refetchWhile(movingTransfer(state.data?.transfers), state.error),
  }
)

export const latestOrdersQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/orders',
  firstOnes,
  {
    ...readPolicy('listOrders'),
    refetchInterval: ({ state }) =>
      refetchWhile(movingOrder(state.data?.orders), state.error),
  }
)

export const latestConversionsQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/conversions',
  firstOnes,
  {
    ...readPolicy('listConversions'),
    refetchInterval: ({ state }) =>
      refetchWhile(movingConversion(state.data?.conversions), state.error),
  }
)
