'use client'

import { queryOptions } from '@tanstack/react-query'

import {
  DECLINE_REASONS,
  isDeclineReason,
  REFERRAL_REASONS,
} from '~domain/onboarding/application'
import { $api, api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

export type KycApplication = components['schemas']['KycApplication']
export type KycApplicationDetail = components['schemas']['KycApplicationDetail']
export type KycApplicationMove = components['schemas']['KycApplicationMove']
export type KycApplicationState = components['schemas']['KycApplicationState']
export type KycActionAnswer =
  components['schemas']['KycApplicationActionAnswer']

type KycListQuery = NonNullable<
  paths['/api/ops/v1/kyc/applications']['get']['parameters']['query']
>

/** Which applications a list shows: one state, or all of them. */
export type KycListFilter = NonNullable<KycListQuery['state']>

/** Applications per page on the screen. The API sends 100 unasked. */
export const KYC_SCREEN_PAGE_SIZE = 25

/** The query for one application, with its cache key. */
export const kycApplicationQueryOptions = (applicationId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/kyc/applications/{applicationId}',
    { params: { path: { applicationId } } },
    readPolicy('getKycApplication')
  )

/** The start of every key of the application lists. */
const kycListsKey = ['listKycReviewQueue'] as const

/** One page of one list: the filters, and where the page starts. */
export interface KycListPage {
  state: KycListFilter
  /** One application by its exact id, or null for every one. */
  id: string | null
  /** The first page when null. */
  cursor: string | null
}

/**
 * One page of a list of applications, with its cache key. While the
 * next page of the same list loads, the page before stays on screen. A
 * list with other filters is not kept.
 */
export const kycListQueryOptions = (page: KycListPage) => {
  const { state, id, cursor } = page
  return queryOptions({
    queryKey: [...kycListsKey, { state, id, cursor }] as const,
    queryFn: async () => {
      const { data } = await api.GET('/api/ops/v1/kyc/applications', {
        params: {
          query: {
            state,
            limit: KYC_SCREEN_PAGE_SIZE,
            ...(id ? { id } : {}),
            ...(cursor ? { cursor } : {}),
          },
        },
      })
      if (!data) throw new Error('No answer')
      return data
    },
    placeholderData: (previous, previousQuery) => {
      const before = previousQuery?.queryKey[1]
      return before?.state === state && before.id === id ? previous : undefined
    },
    ...readPolicy('listKycReviewQueue'),
  })
}

/** How each state of an application reads for staff, with a pill of the kit. */
export const KYC_STATE_PILLS = {
  draft: { status: 'pending', label: 'Draft' },
  submitted: { status: 'processing', label: 'Sent' },
  hosted_check: { status: 'processing', label: 'Check open' },
  checking: { status: 'processing', label: 'Being checked' },
  needs_info: { status: 'held', label: 'More needed' },
  in_review: { status: 'review', label: 'In review' },
  approved: { status: 'settled', label: 'Approved' },
  rejected: { status: 'failed', label: 'Rejected' },
  expired: { status: 'cancelled', label: 'Expired' },
} as const satisfies Record<
  KycApplicationState,
  { status: string; label: string }
>

/** The reason codes the flow and the provider give, in words for staff. */
const FLOW_REASONS: Record<string, string> = {
  ...REFERRAL_REASONS,
  DECLARED_EXPOSED: 'They say they are politically exposed.',
  REFERRED_TO_REVIEW:
    'The provider could not decide, and passed it to a reviewer.',
  INFO_REQUEST_UNKNOWN:
    'The provider asked for something this product has no question for.',
  INFO_REQUESTED: 'The provider asked one more question.',
  CHECK_EXPIRED: 'The provider said the check ran out of time.',
  CHECK_TIMED_OUT: 'The provider gave no final answer within seven days.',
  PROVIDER_REJECTED: 'The provider declined it, for a reason of its own.',
  PROVIDER_UNAVAILABLE: 'The provider could not be reached.',
  PROVIDER_TIMEOUT: 'The provider did not answer in time.',
  PROVIDER_INVALID_REQUEST: 'The provider could not read the request.',
  PROVIDER_UNKNOWN: 'The provider failed in a way it did not explain.',
}

/**
 * A reason code of an application or a move, in words for staff. A
 * code this build does not know is shown as it is.
 */
export function reasonWords(code: string): string {
  if (isDeclineReason(code)) return `${DECLINE_REASONS[code].label}.`
  return Object.hasOwn(FLOW_REASONS, code) ? FLOW_REASONS[code] : code
}

/** The name of who applied, or what is known of them. */
export function applicantName(application: KycApplication): string {
  return (
    application.applicant.name ??
    application.applicant.email ??
    'Unknown applicant'
  )
}
