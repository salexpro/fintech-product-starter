'use client'

import type { StatusPillStatus } from '@acme/ui'
import { TRAVEL_RULE_STATE_LABELS } from '~domain/travel-rule/ops-gate'
import type { TravelRuleState } from '~domain/travel-rule/record'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

export type TravelRule = components['schemas']['TravelRule']
export type TravelRuleSummary = components['schemas']['TravelRuleSummary']

type TravelRuleListQuery = NonNullable<
  paths['/api/ops/v1/travel-rule']['get']['parameters']['query']
>
export type TravelRuleListFilter = NonNullable<TravelRuleListQuery['state']>

/** The query for one record, with its cache key. */
export const travelRuleQueryOptions = (transferId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/travel-rule/{transferId}',
    { params: { path: { transferId } } },
    readPolicy('getTravelRule')
  )

/** One page of the list, with its cache key. */
export const travelRuleListQueryOptions = (query: TravelRuleListQuery) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/travel-rule',
    { params: { query } },
    readPolicy('listTravelRule')
  )

/** The start of every key of the lists, to refresh them all at once. */
export const travelRuleListsKey = ['get', '/api/ops/v1/travel-rule'] as const

const PILLS = {
  recorded: 'pending',
  sent: 'processing',
  in_review: 'held',
  satisfied: 'settled',
  declined: 'failed',
  cancelled: 'cancelled',
} as const satisfies Record<TravelRuleState, StatusPillStatus>

/** How each state is shown, with a pill of the kit. */
export const travelRulePill = (state: TravelRuleState) => ({
  status: PILLS[state],
  label: TRAVEL_RULE_STATE_LABELS[state],
})

/** What the customer is called, for a role that reads the names. */
export const senderOf = ({ names }: TravelRule): string | null =>
  names.status === 'shown' ? names.originator : null

/** Who holds the wallet, as the customer said, in words for ops. */
export function holderWords(
  record: Pick<TravelRuleSummary, 'heldBy' | 'providerName' | 'recipient'>
): string {
  if (record.heldBy === 'provider') {
    return record.providerName ?? 'A provider not on the list'
  }
  return record.recipient === 'self'
    ? "The customer's own wallet"
    : "Another person's wallet"
}
