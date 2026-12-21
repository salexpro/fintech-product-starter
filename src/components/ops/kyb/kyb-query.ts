'use client'

import { queryOptions } from '@tanstack/react-query'

import {
  KYB_APPROVE_REASONS,
  KYB_CHANGE_REQUESTS,
  KYB_REJECT_REASONS,
} from '~domain/business/application'
import { FINDING_REASONS } from '~domain/business/sandbox'
import { $api, api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

export type KybApplicationSummary =
  components['schemas']['KybApplicationSummary']
export type KybApplicationDetail = components['schemas']['KybApplicationDetail']
export type KybApplicationMove = components['schemas']['KybApplicationMove']
export type KybApplicationState = components['schemas']['KybApplicationState']
export type KybListFilter = NonNullable<
  NonNullable<
    paths['/api/ops/v1/kyb/applications']['get']['parameters']['query']
  >['state']
>

/** The query for one application, with its cache key. */
export const kybApplicationQueryOptions = (applicationId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/kyb/applications/{applicationId}',
    { params: { path: { applicationId } } },
    readPolicy('getKybApplication')
  )

/** The start of every key of the lists, to refresh them all. */
export const kybListsKey = ['listKybApplications'] as const

/** One page of one list, with its cache key. */
export const kybListQueryOptions = (page: {
  state: KybListFilter
  id: string | null
  cursor: string | null
}) => {
  const { state, id, cursor } = page
  return queryOptions({
    queryKey: [...kybListsKey, { state, id, cursor }] as const,
    queryFn: async () => {
      const { data } = await api.GET('/api/ops/v1/kyb/applications', {
        params: {
          query: {
            state,
            ...(id ? { id } : {}),
            ...(cursor ? { cursor } : {}),
          },
        },
      })
      if (!data) throw new Error('No answer')
      return data
    },
    // The page before stays while the next one of the same list loads
    placeholderData: (previous, previousQuery) => {
      const before = previousQuery?.queryKey[1]
      return before?.state === state && before.id === id ? previous : undefined
    },
    ...readPolicy('listKybApplications'),
  })
}

/** How each state reads for staff, with a pill of the kit. */
export const KYB_STATE_PILLS = {
  draft: { status: 'pending', label: 'Draft' },
  submitted: { status: 'processing', label: 'Sent' },
  checking: { status: 'processing', label: 'Being checked' },
  in_review: { status: 'review', label: 'In review' },
  needs_info: { status: 'held', label: 'Change asked for' },
  approved: { status: 'settled', label: 'Approved' },
  rejected: { status: 'failed', label: 'Rejected' },
  expired: { status: 'cancelled', label: 'Expired' },
} as const satisfies Record<
  KybApplicationState,
  { status: string; label: string }
>

const REASON_WORDS: Record<string, string> = {
  ...FINDING_REASONS,
  ...Object.fromEntries(
    Object.entries({ ...KYB_REJECT_REASONS, ...KYB_CHANGE_REQUESTS }).map(
      ([code, { label }]) => [code, `${label}.`]
    )
  ),
  ...Object.fromEntries(
    Object.entries(KYB_APPROVE_REASONS).map(([code, label]) => [
      code,
      `${label}.`,
    ])
  ),
  CHECKS_REPORTED: 'The checks have reported.',
  CHECK_TIMED_OUT: 'The provider gave no answer within seven days.',
  LEFT_UNFINISHED: 'The applicant left it for thirty days.',
  PROVIDER_REJECTED: 'The provider gave a reason of its own.',
  PROVIDER_INVALID_REQUEST: 'The provider could not read the request.',
}

/** A reason code in words for staff. One this build does not know stays. */
export const kybReasonWords = (code: string): string =>
  Object.hasOwn(REASON_WORDS, code) ? REASON_WORDS[code] : code
