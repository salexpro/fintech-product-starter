'use client'

import { queryOptions } from '@tanstack/react-query'

import { ASSETS, isAssetCode } from '~domain/money/assets'
import { $api, api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

export type Hold = components['schemas']['Hold']
export type HoldSummary = components['schemas']['HoldSummary']
export type HoldState = components['schemas']['HoldState']
export type HoldRejectNote = components['schemas']['HoldRejectNote']
export type HoldActionAnswer = components['schemas']['HoldActionAnswer']

type HoldListQuery = NonNullable<
  paths['/api/ops/v1/holds']['get']['parameters']['query']
>

/** Which holds a list shows. */
export type HoldListFilter = NonNullable<HoldListQuery['state']>

/** Why a hold was opened, as a list can be narrowed to it. */
export type HoldReason = NonNullable<HoldListQuery['reason']>

/** The query for one hold, with its cache key. */
export const holdQueryOptions = (holdId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/holds/{holdId}',
    { params: { path: { holdId } } },
    readPolicy('getHold')
  )

/** The start of every key of the hold lists, to refresh them all at once. */
export const holdListsKey = ['listHolds'] as const

/** One page of one list of holds: the filters, and where the page starts. */
export interface HoldListPage {
  state: HoldListFilter
  /** Every reason when null. */
  reason: HoldReason | null
  /** The first page when null. */
  cursor: string | null
}

/**
 * One page of a list of holds, with its cache key. While the next page
 * of the same list loads, the page before stays on screen. A list with
 * other filters is not kept: its rows would be shown under the wrong
 * filters.
 */
export const holdListQueryOptions = (page: HoldListPage) => {
  const { state, reason, cursor } = page
  return queryOptions({
    queryKey: [...holdListsKey, { state, reason, cursor }] as const,
    queryFn: async () => {
      const { data } = await api.GET('/api/ops/v1/holds', {
        params: {
          query: {
            state,
            ...(reason ? { reason } : {}),
            ...(cursor ? { cursor } : {}),
          },
        },
      })
      if (!data) throw new Error('No answer')
      return data
    },
    placeholderData: (previous, previousQuery) => {
      const before = previousQuery?.queryKey[1]
      return before?.state === state && before.reason === reason
        ? previous
        : undefined
    },
    ...readPolicy('listHolds'),
  })
}

/** How to write an amount of an asset: its symbol and its decimals. */
export function amountDisplayOf(asset: string) {
  if (!isAssetCode(asset)) return { currency: asset, minDecimals: 0 }
  const known = ASSETS[asset]
  return 'symbol' in known
    ? { symbol: known.symbol, ...known.display }
    : { currency: asset, ...known.display }
}

const dateTime = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/** A time from the API, for people to read. */
export function formatTime(iso: string): string {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? iso : dateTime.format(at)
}

/** Which way the money moves, in words for ops. */
export const DIRECTION_LABELS = {
  in: 'Coming in',
  out: 'Going out',
} as const

export const COUNTERPARTY_KIND_LABELS = {
  bank_account: 'Bank account',
  chain_address: 'Address on chain',
} as const

/** How each state of a hold is shown, with a pill of the kit. */
export const HOLD_STATE_PILLS = {
  open: { status: 'held', label: 'Open' },
  released: { status: 'settled', label: 'Released' },
  rejected: { status: 'failed', label: 'Rejected' },
} as const satisfies Record<HoldState, { status: string; label: string }>
