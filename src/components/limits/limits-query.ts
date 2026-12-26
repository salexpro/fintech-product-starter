'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components } from '~lib/api/schema.gen'

export type Limits = components['schemas']['Limits']

const SECOND = 1_000
/** The longest a timer of a browser can wait, some 24 days. */
const LONGEST_WAIT = 2 ** 31 - 1

/**
 * How long until time alone lets more move. The limits are then read again,
 * so a page that is left open never holds somebody to what is over. False
 * when no such moment is known.
 */
export function untilMoreMayMove(
  limits: Limits | undefined,
  now: number = Date.now()
): number | false {
  if (!limits) return false
  const moments = [
    limits.withdrawal.room.USD.next?.at,
    limits.withdrawal.room.ACUSD.next?.at,
    limits.deposit.room.USD.next?.at,
    limits.nextLevel?.at,
  ].flatMap((at) => (at ? [Date.parse(at)] : []))
  if (moments.length === 0) return false
  // A second later, and never in a hurry: the clock of the browser may be
  // ahead of the one that decides
  const wait = Math.min(...moments) - now + SECOND
  return Math.min(Math.max(wait, 10 * SECOND), LONGEST_WAIT)
}

/**
 * How much the customer may move. A flow that moves money invalidates this
 * key with the balances, once the server has confirmed the move.
 */
export const limitsQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/me/limits',
  {},
  {
    ...readPolicy('getLimits'),
    refetchInterval: ({ state }) => untilMoreMayMove(state.data),
  }
)

export const limitsQueryKey = limitsQueryOptions.queryKey
