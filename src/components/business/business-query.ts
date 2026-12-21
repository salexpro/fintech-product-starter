'use client'

import { businessMovesByItself } from '~domain/business/status'
import { $api } from '~lib/api/client'
import { pollInterval, stopOnClientError } from '~lib/api/polling'
import { readPolicy } from '~lib/api/query-policy'
import type { components } from '~lib/api/schema.gen'

/** Where the business stands, as GET /api/v1/business returns it. */
export type BusinessData = components['schemas']['Business']
export type BusinessApplicationData = NonNullable<BusinessData['application']>

/** The query for where the business of the caller stands. */
export const businessQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/business',
  {},
  readPolicy('getBusiness')
)

/**
 * How long the page waits before it asks again, or false to stop: while
 * the checks or a reviewer have the next step, often just after a move
 * and less often later, as the page of identity checks does.
 */
export function businessRefetchInterval(
  query: { data: BusinessData | undefined; error: unknown },
  now: number = Date.now()
): number | false {
  if (stopOnClientError(query.error)) return false
  return pollInterval({
    isFinal: !businessMovesByItself(query.data?.status),
    lastChangedAt: query.data?.timeline.at(-1)?.at ?? null,
    now,
  })
}
