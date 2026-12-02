'use client'

import { z } from 'zod'

import {
  CONVERSION_STATES,
  type ConversionState,
} from '~domain/conversions/conversion'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'
import { defineUrlState, type UrlValues } from '~lib/url-state'

export type OpsConversion = components['schemas']['OpsConversion']
export type OpsConversionSummary = components['schemas']['OpsConversionSummary']
export type ConversionOpsActionAnswer =
  components['schemas']['ConversionOpsActionAnswer']

type ListQuery = NonNullable<
  paths['/api/ops/v1/conversions']['get']['parameters']['query']
>

/** The path of the list, the start of the key of every page of it. */
export const CONVERSION_LIST_PATH = '/api/ops/v1/conversions'

/** An id in full, or nothing. Checked before it reaches the URL. */
const idField = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/)
  .default('')

/**
 * The view of the conversions screen, a tab kept in the query string:
 * the stuck ones first. Apart from the filters, so clearing them keeps
 * the tab.
 */
export const conversionView = defineUrlState({
  view: z.enum(['stuck', 'all']).default('stuck'),
})

/** The filters of the conversions screen, kept in the query string. */
export const conversionFilters = defineUrlState({
  state: z.enum(['any', ...CONVERSION_STATES]).default('any'),
  direction: z.enum(['any', 'mint', 'burn']).default('any'),
  /** What the id field holds: a conversion id or a customer id. */
  find: z.enum(['conversion', 'customer']).default('conversion'),
  id: idField,
})

export type ConversionFilterValues = UrlValues<
  (typeof conversionFilters)['shape']
>
export type ConversionView = UrlValues<(typeof conversionView)['shape']>['view']

/** The query of the list for the view, the filters and the page shown. */
export function conversionListQuery(
  view: ConversionView,
  values: ConversionFilterValues,
  cursor: string | null
): ListQuery {
  return {
    view,
    ...(values.state === 'any' ? {} : { state: values.state }),
    ...(values.direction === 'any' ? {} : { direction: values.direction }),
    ...(values.id === ''
      ? {}
      : values.find === 'customer'
        ? { customerId: values.id }
        : { conversionId: values.id }),
    ...(cursor ? { cursor } : {}),
  }
}

/** One page of the list, with its cache key. */
export const conversionListQueryOptions = (
  view: ConversionView,
  values: ConversionFilterValues,
  cursor: string | null
) =>
  $api.queryOptions(
    'get',
    CONVERSION_LIST_PATH,
    { params: { query: conversionListQuery(view, values, cursor) } },
    readPolicy('listOpsConversions')
  )

/** The start of the key of every page of the list, to refresh them all. */
export const conversionListsKey = ['get', CONVERSION_LIST_PATH] as const

/** One conversion, with its cache key. */
export const opsConversionQueryOptions = (conversionId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/conversions/{conversionId}',
    { params: { path: { conversionId } } },
    readPolicy('getOpsConversion')
  )

/** The link to the conversions of one customer. */
export const customerConversionsHref = (customerId: string) =>
  `/ops/conversions?view=all&find=customer&id=${customerId}`

/** The states of a conversion, in words for ops. */
export const CONVERSION_STATE_LABELS: Record<ConversionState, string> = {
  locked: 'Locked',
  submitted: 'At the issuer',
  confirmed: 'Confirmed',
  failed: 'Failed',
}

export const CONVERSION_STATE_PILLS = {
  locked: 'pending',
  submitted: 'processing',
  confirmed: 'settled',
  failed: 'failed',
} as const satisfies Record<ConversionState, string>

/** What a conversion does, in a few words. */
export const DIRECTION_LABELS = {
  mint: 'Dollars to ACUSD',
  burn: 'ACUSD to dollars',
} as const
