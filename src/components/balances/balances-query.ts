'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'

/**
 * The query for the customer's balances, with its cache key. A flow
 * that moves money invalidates this key when the server has confirmed
 * the move, so the card reloads what the ledger says. Nothing writes a
 * guess into this cache.
 */
export const balancesQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/balances',
  {},
  readPolicy('listBalances')
)

export const balancesQueryKey = balancesQueryOptions.queryKey
