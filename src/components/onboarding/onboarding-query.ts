'use client'

import { $api } from '~lib/api/client'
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
