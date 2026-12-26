'use client'

import type { StatusPillStatus } from '@acme/ui'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

export type Approval = components['schemas']['Approval']
export type ApprovalSummary = components['schemas']['ApprovalSummary']
export type RecordApproval = components['schemas']['RecordApproval']

type ApprovalListQuery = NonNullable<
  paths['/api/ops/v1/approvals']['get']['parameters']['query']
>
export type ApprovalListFilter = NonNullable<ApprovalListQuery['state']>

/** The query for one request, with its cache key. */
export const approvalQueryOptions = (approvalId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/approvals/{approvalId}',
    { params: { path: { approvalId } } },
    readPolicy('getApproval')
  )

/** One page of the list, with its cache key. */
export const approvalListQueryOptions = (query: ApprovalListQuery) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/approvals',
    { params: { query } },
    readPolicy('listApprovals')
  )

/** How each state is shown, with a pill of the kit. */
export const APPROVAL_PILLS = {
  pending: { status: 'held', label: 'Waiting' },
  approved: { status: 'settled', label: 'Approved' },
  declined: { status: 'failed', label: 'Declined' },
  withdrawn: { status: 'cancelled', label: 'Withdrawn' },
  lapsed: { status: 'cancelled', label: 'Lapsed' },
} as const satisfies Record<
  Approval['state'],
  { status: StatusPillStatus; label: string }
>

/** What joins the title of a request to its amount: "Release a hold of". */
export const joinsAmount = (action: Approval['action']) =>
  action === 'travel_rule.approve' ? 'for' : 'of'

/** The page of the record a request is about. A user has none. */
export function subjectLink(
  subject: Approval['subject']
): { href: string; label: string } | null {
  switch (subject.type) {
    case 'screening_hold':
      return { href: `/ops/holds/${subject.id}`, label: 'Open the hold' }
    case 'transfer':
      return {
        href: `/ops/transfers/${subject.id}`,
        label: 'Open the transfer',
      }
    case 'travel_rule_record':
      return {
        href: `/ops/travel-rule/${subject.id}`,
        label: 'Open the Travel Rule record',
      }
    case 'customer':
      return {
        href: `/ops/customers/${subject.id}`,
        label: 'Open the customer',
      }
    case 'user':
      return null
  }
}
