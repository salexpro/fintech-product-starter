'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'

/** The query for the list of users, with its cache key. */
export const usersQueryOptions = $api.queryOptions(
  'get',
  '/api/ops/v1/users',
  {},
  readPolicy('listUsers')
)

export const usersQueryKey = usersQueryOptions.queryKey
