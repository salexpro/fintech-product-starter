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

/** Whether an amount the API sent is zero, whatever its decimals. */
const isZero = (amount: string) => /^-?0+(\.0+)?$/.test(amount)

/**
 * Whether any balance has money on its way or set aside for a request.
 * The ledger will change such a balance without the customer doing
 * anything: a deposit settles, a withdrawal leaves, an order fills. So
 * a screen that shows balances asks again while this holds.
 */
export function hasMoneyMoving(
  balances: readonly { pending: string; locked: string }[]
): boolean {
  return balances.some(
    (balance) => !isZero(balance.pending) || !isZero(balance.locked)
  )
}
