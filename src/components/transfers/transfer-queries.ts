'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

/** A transfer as the API sends it, with the state made for people. */
export type ApiTransfer = components['schemas']['Transfer']
export type ApiFundingSource = components['schemas']['FundingSource']
export type ApiTimelineEntry = components['schemas']['TimelineEntry']
export type ApiDestination = components['schemas']['ListedDestination']

/** One transfer with its timeline, as GET /api/v1/transfers/{id} returns it. */
export type TransferWithTimeline =
  paths['/api/v1/transfers/{transferId}']['get']['responses'][200]['content']['application/json']

/** One page of the list, as GET /api/v1/transfers returns it. */
export type TransferPage =
  paths['/api/v1/transfers']['get']['responses'][200]['content']['application/json']

/**
 * When a transfer last changed, as far as its customer can tell: the
 * time of the last step on its timeline, or when it was made. The
 * screens ask again less often the longer ago that was (pollInterval).
 */
export function lastChangeOf(
  detail: TransferWithTimeline | undefined
): string | undefined {
  return detail?.timeline.at(-1)?.at ?? detail?.transfer.createdAt
}

/**
 * The newest of the transfers on a page that are still under way, or
 * null when every one has its answer and nothing needs asking again.
 */
export function newestMovingOf(page: TransferPage | undefined): string | null {
  let newest: string | null = null
  for (const transfer of page?.transfers ?? []) {
    if (transfer.final) continue
    if (newest === null || transfer.createdAt > newest) {
      newest = transfer.createdAt
    }
  }
  return newest
}

/** The linked bank accounts. The same two for everyone in the demo. */
export const fundingSourcesQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/funding-sources',
  {},
  readPolicy('listFundingSources')
)

/** The addresses the customer can send ACUSD to. */
export const destinationsQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/destinations',
  {},
  readPolicy('listDestinations')
)

/** One transfer. The status view polls it until it is final. */
export function transferQueryOptions(transferId: string) {
  return $api.queryOptions(
    'get',
    '/api/v1/transfers/{transferId}',
    { params: { path: { transferId } } },
    readPolicy('getTransfer')
  )
}

/** The key every page of the list sits under, to refresh them all at once. */
export const transfersQueryKey = ['transfers', 'list'] as const

/**
 * The body of a successful answer. The client throws for every failed
 * response, so a body is always there after an await. The types do
 * not know that, and this says it once.
 */
export function bodyOf<Body>(data: Body | undefined): Body {
  if (data === undefined) throw new Error('The server sent an empty answer')
  return data
}
