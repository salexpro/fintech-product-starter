'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

/** A transfer as the API sends it, with the state made for people. */
export type ApiTransfer = components['schemas']['Transfer']
export type ApiFundingSource = components['schemas']['FundingSource']
export type ApiTimelineEntry = components['schemas']['TimelineEntry']
export type ApiDestination = components['schemas']['Destination']

/** One transfer with its timeline, as GET /api/v1/transfers/{id} returns it. */
export type TransferWithTimeline =
  paths['/api/v1/transfers/{transferId}']['get']['responses'][200]['content']['application/json']

/** One page of the list, as GET /api/v1/transfers returns it. */
export type TransferPage =
  paths['/api/v1/transfers']['get']['responses'][200]['content']['application/json']

/**
 * How often a transfer that is not final is asked about again. The
 * request also starts a short run of background work on the server, so
 * a person who is watching keeps the transfer moving.
 */
export const TRANSFER_POLL_MS = 2_000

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
