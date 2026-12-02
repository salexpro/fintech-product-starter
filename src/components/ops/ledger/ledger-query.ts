'use client'

import * as templates from '~domain/ledger/templates'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, operations } from '~lib/api/schema.gen'

export type LedgerHealth = components['schemas']['LedgerHealth']
export type Journal = components['schemas']['Journal']
export type JournalSummary = components['schemas']['JournalSummary']
export type JournalsQuery = NonNullable<
  operations['listJournals']['parameters']['query']
>

/**
 * The ledger checked against its entries. It reads every entry, so it
 * is asked for when the screen opens or when a person asks again, not
 * each time the window takes focus.
 */
export const ledgerHealthQueryOptions = () =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/ledger/health',
    {},
    {
      ...readPolicy('getLedgerHealth'),
      staleTime: 5 * 60_000,
      refetchOnWindowFocus: false,
    }
  )

/** One page of journals, for the filters and cursor given. */
export const journalsQueryOptions = (query: JournalsQuery) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/ledger/journals',
    { params: { query } },
    readPolicy('listJournals')
  )

/** One journal. */
export const journalQueryOptions = (journalId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/ledger/journals/{journalId}',
    { params: { path: { journalId } } },
    readPolicy('getJournal')
  )

/** Every kind a posting template writes, in the order they are listed. */
const TEMPLATE_KINDS = Object.values(templates).flatMap((value) =>
  typeof value === 'function' &&
  'kind' in value &&
  typeof value.kind === 'string'
    ? [value.kind]
    : []
)

/** Groups of kinds, by their first words. Each takes its reverts too. */
const KIND_GROUPS = [
  { value: 'deposit', label: 'Deposits' },
  { value: 'withdrawal', label: 'Withdrawals' },
  { value: 'conversion', label: 'Conversions' },
  { value: 'conversion.mint', label: 'Conversions to ACUSD' },
  { value: 'conversion.burn', label: 'Conversions to dollars' },
  { value: 'trade', label: 'Trades' },
] as const

/** The choices of the kind filter: the groups, then each kind. */
export const JOURNAL_KIND_OPTIONS = [
  ...KIND_GROUPS,
  ...[...new Set(TEMPLATE_KINDS)].sort().map((kind) => ({
    value: kind,
    label: kind,
  })),
]

/** An amount and its asset, for staff: 250.00 USD. */
export const amountText = (amount: string, asset: string) =>
  `${amount} ${asset}`
