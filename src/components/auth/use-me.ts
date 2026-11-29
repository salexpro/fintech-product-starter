'use client'

import { useQuery } from '@tanstack/react-query'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'

/**
 * The query for the signed-in user. The key lives here and nowhere
 * else, so the layout that seeds the cache and the hook that reads it
 * cannot drift apart.
 */
export const meQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/me',
  {},
  readPolicy('getMe')
)

export const meQueryKey = meQueryOptions.queryKey

/**
 * The signed-in user with roles and permissions. The layout puts the
 * server's answer in the cache before the first render, so this has
 * data from the start and refreshes in the background.
 */
export function useMe() {
  return useQuery(meQueryOptions)
}
