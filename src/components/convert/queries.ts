'use client'

import {
  isConversionFinal,
  isConversionState,
} from '~domain/conversions/conversion'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'

/** How often a conversion in progress is asked for while it is on screen. */
export const CONVERSION_REFRESH_MS = 2_000

/** One conversion, asked for again until it is final. */
export function conversionQueryOptions(conversionId: string) {
  return $api.queryOptions(
    'get',
    '/api/v1/conversions/{conversionId}',
    { params: { path: { conversionId } } },
    {
      ...readPolicy('getConversion'),
      staleTime: 0,
      refetchInterval: (query) => {
        const state = query.state.data?.conversion.state
        return isConversionState(state) && isConversionFinal(state)
          ? false
          : CONVERSION_REFRESH_MS
      },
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
