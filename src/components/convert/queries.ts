'use client'

import {
  isConversionFinal,
  isConversionState,
} from '~domain/conversions/conversion'
import { $api } from '~lib/api/client'
import { pollInterval, stopOnClientError } from '~lib/api/polling'
import { readPolicy } from '~lib/api/query-policy'

/** What the interval of one conversion is worked out from. */
interface ConversionAnswer {
  conversion: { state: string; createdAt: string }
  timeline: readonly { at: string }[]
}

/**
 * When to ask for a conversion again (pollInterval): never once it is
 * final or after a 4xx, and from 2 to 60 seconds with the time since
 * its last step. Its row is touched by every poll, so the row's own
 * time is not a move.
 */
export function conversionRefetchInterval(
  query: { state: { data?: ConversionAnswer; error: unknown } },
  now: number = Date.now()
): number | false {
  const { data, error } = query.state
  if (stopOnClientError(error)) return false
  const state = data?.conversion.state
  return pollInterval({
    isFinal: isConversionState(state) && isConversionFinal(state),
    lastChangedAt: data?.timeline.at(-1)?.at ?? data?.conversion.createdAt,
    now,
  })
}

/** One conversion, asked for again until it is final. */
export function conversionQueryOptions(conversionId: string) {
  return $api.queryOptions(
    'get',
    '/api/v1/conversions/{conversionId}',
    { params: { path: { conversionId } } },
    {
      ...readPolicy('getConversion'),
      staleTime: 0,
      refetchInterval: (query) => conversionRefetchInterval(query),
    }
  )
}

/** The latest conversions of the customer. */
export const recentConversionsQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/conversions',
  { params: { query: { limit: 5 } } },
  readPolicy('listConversions')
)

export const recentConversionsQueryKey = recentConversionsQueryOptions.queryKey
