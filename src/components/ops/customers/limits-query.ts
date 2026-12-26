'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components } from '~lib/api/schema.gen'

export type CustomerLimits = components['schemas']['CustomerLimits']

/** The query for the limits of one customer, with its cache key. */
export const customerLimitsQueryOptions = (customerId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/customers/{customerId}/limits',
    { params: { path: { customerId } } },
    readPolicy('getCustomerLimits')
  )
