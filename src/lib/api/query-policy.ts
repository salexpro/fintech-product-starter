import { QueryClient, type DefaultOptions } from '@tanstack/react-query'

import { isApiError } from './errors'
import type { OperationId } from './operations.gen'

/**
 * How reads are cached and how writes are sent, in one place.
 *
 * Reads may be retried and may be a little stale. Writes may not: a
 * write is sent once, and whether it worked is whatever the server
 * said. Nothing here shows a success before the server confirms it.
 */

const SECOND = 1000
const MINUTE = 60 * SECOND

/** Reads are retried twice, and only when trying again can help. */
export function retryRead(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false
  if (isApiError(error)) {
    // A 4xx is an answer. Asking again gets the same one.
    return error.status >= 500 || error.status === 408
  }
  // No response at all: the network, most likely
  return true
}

export interface ReadPolicy {
  /** How long a result counts as fresh and is not fetched again. */
  staleTime: number
  /** How long an unused result stays in memory. */
  gcTime?: number
}

const DEFAULT_READ: ReadPolicy = { staleTime: 30 * SECOND, gcTime: 5 * MINUTE }

/**
 * Per-operation overrides, keyed by operationId. The type is the list
 * of operations the API has, so a renamed operation fails the build
 * here instead of losing its policy without a sound.
 */
export const READ_POLICY: Partial<Record<OperationId, ReadPolicy>> = {
  // Roles change rarely, and the server checks them on every request
  getMe: { staleTime: MINUTE },
  // Money. A flow that moves it refreshes this when it is done, and a
  // short life covers a change made somewhere else.
  listBalances: { staleTime: 10 * SECOND },
  // How much may move goes with it
  getLimits: { staleTime: 10 * SECOND },
  getPortfolio: { staleTime: 10 * SECOND },
  // The past keeps its shape. A new point comes every minute at most
  getPortfolioHistory: { staleTime: MINUTE },
  getPriceHistory: { staleTime: MINUTE },
  // Changes when identity is verified or staff act on the account. The
  // flow that causes a change refreshes it, so this is for the rest.
  getCapabilities: { staleTime: 30 * SECOND },
  // Changes only when the person adds or removes a factor
  listStepUpMethods: { staleTime: 5 * MINUTE },
  // Staff look at this to act on it, so keep it close to live
  listUsers: { staleTime: 15 * SECOND },
  // Staff ask for a second person on one page and look for it here
  listApprovals: { staleTime: 0 },
  // Asked to learn the state right now
  getHealth: { staleTime: 0, gcTime: 0 },
}

export function readPolicy(operationId: OperationId): ReadPolicy {
  return READ_POLICY[operationId] ?? DEFAULT_READ
}

/**
 * Options for a mutation that calls a write operation.
 *
 * - `retry: 0`. A write is never sent again on its own. A failed write
 *   may have reached the server, so only the person, or a retry under
 *   the same idempotency key, may repeat it.
 * - `scope`. Mutations in one scope run one after the other, so two
 *   copies of a write are never in flight at once. That does not make a
 *   double click send once. The second waits for the first, and when
 *   the first succeeds its idempotency key is released, so the second
 *   goes out under a new key and is a second request. A money form
 *   guards its submit with useSubmitGuard (submit-guard.ts), which
 *   drops the second click before anything is sent.
 *
 * - `networkMode: 'always'`. A write is never paused while the browser
 *   is offline, to go out by itself once the connection returns. It
 *   runs at once, the client refuses to send it, and the person reads
 *   "You are offline. Nothing was sent." (offline.ts).
 *
 * Give `parts` to tell apart writes that may run side by side, such as
 * role changes for two different users.
 */
export function writePolicy(
  operationId: OperationId,
  ...parts: readonly string[]
) {
  const mutationKey = [operationId, ...parts] as const
  return {
    mutationKey,
    retry: 0,
    networkMode: 'always',
    scope: { id: mutationKey.join(':') },
  } as const
}

export const QUERY_DEFAULTS: DefaultOptions = {
  queries: {
    ...DEFAULT_READ,
    retry: retryRead,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8 * SECOND),
    refetchOnWindowFocus: true,
  },
  // Also for a mutation that forgot to ask for writePolicy
  mutations: { retry: 0, networkMode: 'always' },
}

/** A query client with the defaults above. One per browser tab. */
export function createQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: QUERY_DEFAULTS })
}
