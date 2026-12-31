'use client'

import {
  isConversionFinal,
  isConversionState,
} from '~domain/conversions/conversion'
import { $api, api } from '~lib/api/client'
import { pollInterval, stopOnClientError } from '~lib/api/polling'
import { readPolicy } from '~lib/api/query-policy'

import type { ApiConversion } from './types'

export interface ConversionsPage {
  conversions: ApiConversion[]
  nextCursor: string | null
}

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

/**
 * As many as the page brings: LATEST, which cannot be imported here, since
 * its file draws with this one.
 */
const FIRST_CONVERSIONS = 5

/** What the page comes with (formState): the first few of the list. */
export const firstConversionsQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/conversions',
  { params: { query: { limit: FIRST_CONVERSIONS } } },
  readPolicy('listConversions')
)

/** Rows that "Show more" adds. */
const MORE_CONVERSIONS = 20

/** The conversions of the customer, newest first: a few, and then more. */
export const conversionsListQueryOptions = {
  queryKey: ['conversions', 'list'] as const,
  initialPageParam: null as string | null,
  queryFn: async ({
    pageParam,
  }: {
    pageParam: string | null
  }): Promise<ConversionsPage> => {
    const { data } = await api.GET('/api/v1/conversions', {
      params: {
        query: pageParam
          ? { limit: MORE_CONVERSIONS, cursor: pageParam }
          : { limit: FIRST_CONVERSIONS },
      },
    })
    // The client throws for every failure, so a page is always there
    if (!data) throw new Error('The conversions response had no body')
    return data
  },
  getNextPageParam: (page: ConversionsPage) => page.nextCursor,
  ...readPolicy('listConversions'),
}

export const conversionsListQueryKey = conversionsListQueryOptions.queryKey
