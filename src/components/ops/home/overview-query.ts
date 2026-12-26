'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components } from '~lib/api/schema.gen'

export type OpsOverview = components['schemas']['OpsOverview']
export type OpsMoney = components['schemas']['OpsMoney']

/** How often each is asked for again while the home is open. */
const COUNTS_REFRESH_MS = 30_000
const MONEY_REFRESH_MS = 60_000

/**
 * The query of the home's counts, with its cache key. A decision on a
 * record of a queue marks it to be asked for again, so the home is up
 * to date when the person goes back to it.
 */
export const opsOverviewQueryOptions = () =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/overview',
    {},
    { ...readPolicy('getOpsOverview'), refetchInterval: COUNTS_REFRESH_MS }
  )

/** The query of the home's figures of money and its chart. */
export const opsMoneyQueryOptions = () =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/overview/money',
    {},
    { ...readPolicy('getOpsMoney'), refetchInterval: MONEY_REFRESH_MS }
  )
