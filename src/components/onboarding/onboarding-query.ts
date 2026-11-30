'use client'

import { onboardingMovesByItself } from '~domain/onboarding/status'
import { $api } from '~lib/api/client'
import { pollInterval, stopOnClientError } from '~lib/api/polling'
import { readPolicy } from '~lib/api/query-policy'
import type { components } from '~lib/api/schema.gen'

/** Where the person stands, as GET /api/v1/onboarding returns it. */
export type OnboardingData = components['schemas']['Onboarding']
export type OnboardingApplicationData =
  components['schemas']['OnboardingApplication']
export type OnboardingAnswersData = components['schemas']['OnboardingAnswers']

/**
 * The query for where the person stands with identity verification,
 * with its cache key. The writes put the server's answer in this cache
 * once it has arrived. Nothing writes a guess into it.
 */
export const onboardingQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/onboarding',
  {},
  readPolicy('getOnboarding')
)

export const onboardingQueryKey = onboardingQueryOptions.queryKey

/**
 * How long the page waits before it asks again, for `refetchInterval`,
 * or false to stop. It asks while something other than the person can
 * move the application on: often just after a step, less often the
 * longer nothing happens. The time is the last step of the timeline,
 * not the row's `updatedAt`, which every poll of the sweeper bumps. It
 * stops for an answer that asking again would not change, such as a
 * session that ended.
 */
export function onboardingRefetchInterval(
  query: { data: OnboardingData | undefined; error: unknown },
  now: number = Date.now()
): number | false {
  if (stopOnClientError(query.error)) return false
  const view = query.data
  return pollInterval({
    isFinal:
      !view || !onboardingMovesByItself(view.status, view.application?.state),
    lastChangedAt: view?.timeline.at(-1)?.at ?? null,
    now,
  })
}
