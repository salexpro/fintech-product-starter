'use client'

import { useQuery } from '@tanstack/react-query'

import { useHydrated } from '@acme/ui'
import {
  INELIGIBLE_REASON_COPY,
  type Action,
  type IneligibleReason,
} from '~domain/eligibility/capabilities'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'

/**
 * The query for what the signed-in user may do with their money. The
 * key lives here and nowhere else, so whatever refreshes it after a
 * change (identity verified, a second factor set up) and whatever reads
 * it cannot drift apart.
 */
export const capabilitiesQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/me/capabilities',
  {},
  readPolicy('getCapabilities')
)

export const capabilitiesQueryKey = capabilitiesQueryOptions.queryKey

/**
 * Every action and whether it is open to the signed-in user. A hint
 * for the interface: the server checks again on the write itself.
 */
export function useCapabilities() {
  return useQuery(capabilitiesQueryOptions)
}

/** Where one action stands, in the shape a control needs. */
export interface CapabilityState {
  /** True only once the server has said so. */
  allowed: boolean
  /** The answer is still on its way. */
  pending: boolean
  /** Why not, as a stable code. Null when allowed or not known yet. */
  reason: IneligibleReason | null
  /** The same, as a sentence to show. Null when there is nothing to say. */
  message: string | null
}

/** Shown when the answer could not be loaded. */
export const CAPABILITY_UNKNOWN_MESSAGE =
  'We could not check what your account can do. Try again in a moment.'

/**
 * Whether one action is open to the signed-in user, and what to tell
 * them if it is not.
 *
 * It fails closed. While the answer is unknown, or could not be loaded,
 * the action is not allowed. Neither is it until the page is live, although
 * the answer comes with it: a form that is open in the server's HTML could
 * be sent by the browser itself, past all that the page does on a submit.
 */
export function useCapability(action: Action): CapabilityState {
  const { data, isPending, isError } = useCapabilities()
  const isLive = useHydrated()
  const capability = data?.capabilities[action]

  if (capability?.allowed) {
    return { allowed: isLive, pending: !isLive, reason: null, message: null }
  }
  if (capability) {
    return {
      allowed: false,
      pending: false,
      reason: capability.reason,
      message: INELIGIBLE_REASON_COPY[capability.reason],
    }
  }
  return {
    allowed: false,
    pending: isPending,
    reason: null,
    message: isError ? CAPABILITY_UNKNOWN_MESSAGE : null,
  }
}
