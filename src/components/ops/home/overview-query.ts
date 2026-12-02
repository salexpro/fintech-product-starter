'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components } from '~lib/api/schema.gen'

export type OpsOverview = components['schemas']['OpsOverview']

/** How often the counts are asked for again while the home is open. */
const REFRESH_MS = 30_000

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
    { ...readPolicy('getOpsOverview'), refetchInterval: REFRESH_MS }
  )
