'use client'

import { queryOptions } from '@tanstack/react-query'

import type { StatusPillStatus } from '@acme/ui'
import { isInFlightState } from '~domain/transfers/states'
import { $api, api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components } from '~lib/api/schema.gen'

export type OpsCustomer = components['schemas']['OpsCustomer']
export type OpsCustomerSummary = components['schemas']['OpsCustomerSummary']
export type CustomerStatus = components['schemas']['CustomerStatus']

/** What the list shows: the filters, and where the page starts. */
export interface CustomerListPage {
  /** Every status when null. */
  status: CustomerStatus | null
  /** An id, an email address or the start of a name, or nothing. */
  search: string
  /** The first page when null. A search has one page. */
  cursor: string | null
}

/**
 * One page of the list, or what a search finds, with its cache key. A search
 * goes out in the body of a request, never in an address: it is a name or an
 * email address (docs/security.md).
 */
export const customerListQueryOptions = ({
  status,
  search,
  cursor,
}: CustomerListPage) =>
  queryOptions({
    queryKey: ['listOpsCustomers', { status, search, cursor }] as const,
    queryFn: async ({ signal }) => {
      const only = status ? { status } : {}
      if (search !== '') {
        const { data } = await api.POST('/api/ops/v1/customers/search', {
          body: { search, ...only },
          signal,
        })
        if (!data) throw new Error('No answer')
        return { ...data, nextCursor: null }
      }
      const { data } = await api.GET('/api/ops/v1/customers', {
        params: { query: { ...only, ...(cursor ? { cursor } : {}) } },
        signal,
      })
      if (!data) throw new Error('No answer')
      return { ...data, truncated: false }
    },
    ...readPolicy('listOpsCustomers'),
  })

/** One customer as a whole, with its cache key. */
export const customerQueryOptions = (customerId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/customers/{customerId}',
    { params: { path: { customerId } } },
    readPolicy('getOpsCustomer')
  )

/**
 * When something under way last changed that goes on by itself, or null when
 * all of it waits for a person or there is none. The page asks again while
 * there is such a thing, as the pages of the records do: after a freeze the
 * broker answers within seconds.
 */
export function lastMoveOf({
  underWay,
  frozen,
}: Pick<OpsCustomer, 'underWay' | 'frozen'>): string | null {
  const moving = [
    ...(underWay.transfers ?? [])
      .map(({ transfer }) => transfer)
      .filter(({ kind, state }) => isInFlightState(kind, state))
      .map(({ createdAt }) => createdAt),
    ...(underWay.orders ?? [])
      .filter(({ order }) => order.stuck === null)
      .map(({ order }) => order.updatedAt),
    ...(underWay.conversions ?? [])
      .filter(({ conversion }) => conversion.stuck === null)
      .map(({ conversion }) => conversion.updatedAt),
  ]
  // Times of the API are all written alike, so the last is the latest
  return moving.length > 0
    ? ([...moving, frozen?.at ?? ''].sort().at(-1) ?? null)
    : null
}

/** How each status of an account is shown, with a pill of the kit. */
export const CUSTOMER_STATUS_PILLS = {
  active: { status: 'settled', label: 'Active' },
  restricted: { status: 'held', label: 'Frozen' },
  closed: { status: 'cancelled', label: 'Closed' },
} as const satisfies Record<
  CustomerStatus,
  { status: StatusPillStatus; label: string }
>

export const CUSTOMER_KIND_LABELS = {
  person: 'Person',
  business: 'Business',
} as const satisfies Record<OpsCustomerSummary['kind'], string>
