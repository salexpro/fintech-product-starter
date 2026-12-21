'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'
import { z } from 'zod'

import {
  AmountDisplay,
  Button,
  Card,
  DataTable,
  StatusPill,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { amountDisplayOf, formatTime } from '~components/ops/holds/holds-query'
import { TRAVEL_RULE_STATE_LABELS } from '~domain/travel-rule/ops-gate'
import { TRAVEL_RULE_STATES } from '~domain/travel-rule/record'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  holderWords,
  travelRuleListQueryOptions,
  travelRulePill,
  type TravelRuleListFilter,
  type TravelRuleSummary,
} from './travel-rule-query'

/** The queue first, then every record, then each other state. */
const STATES: readonly { value: TravelRuleListFilter; label: string }[] = [
  { value: 'in_review', label: TRAVEL_RULE_STATE_LABELS.in_review },
  { value: 'all', label: 'All' },
  ...TRAVEL_RULE_STATES.filter((state) => state !== 'in_review').map(
    (state) => ({ value: state, label: TRAVEL_RULE_STATE_LABELS[state] })
  ),
]

const travelRuleFilters = defineUrlState({
  state: z.enum([...TRAVEL_RULE_STATES, 'all'] as const).default('in_review'),
})

function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const columnsFor = (queue: boolean): DataTableColumn<TravelRuleSummary>[] => [
  {
    id: 'amount',
    header: 'Amount',
    cell: (record) => (
      <AmountDisplay value={record.amount} {...amountDisplayOf(record.asset)} />
    ),
  },
  {
    id: 'customer',
    header: 'Customer',
    cell: (record) =>
      record.customerName === null ? (
        <code className="text-body-sm">{record.customerId.slice(0, 8)}</code>
      ) : (
        <span className="[overflow-wrap:anywhere]">{record.customerName}</span>
      ),
  },
  // The reason says of the wallet what matters while a record waits
  queue
    ? {
        id: 'reason',
        header: 'Why it waits',
        cell: (record) => record.reviewLabel,
      }
    : { id: 'wallet', header: 'Wallet', cell: holderWords },
  {
    id: 'at',
    header: queue ? 'Waiting since' : 'Made',
    numeric: true,
    cell: (record) =>
      formatTime(
        queue ? (record.reviewAt ?? record.createdAt) : record.createdAt
      ),
  },
  {
    id: 'state',
    header: 'State',
    cell: (record) => <StatusPill {...travelRulePill(record.state)} />,
  },
]

/**
 * The Travel Rule records, a page at a time: the ones that wait for a
 * person first, the longest wait on top, and any other by state. A
 * customer is named only to a role that decides records. The
 * filter and the page are kept in the query string.
 */
export function TravelRuleQueue() {
  const filters = useUrlState(travelRuleFilters)
  const { state } = filters.values
  const queue = state === 'in_review'
  const records = useQuery(
    travelRuleListQueryOptions({
      state,
      ...(filters.cursor ? { cursor: filters.cursor } : {}),
    })
  )
  const tableId = useId()

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        state={filters}
        label="Filter Travel Rule records"
        selects={[{ key: 'state', label: 'State', options: STATES }]}
      />
      <Card padding="none" className="overflow-hidden">
        {records.isError && records.data && (
          <p className="px-4 pt-4 text-body-sm text-fg-muted">
            The records could not be loaded again. These are the ones loaded
            before.
          </p>
        )}
        <DataTable
          id={tableId}
          columns={columnsFor(queue)}
          rows={records.data?.records ?? []}
          rowKey={(record) => record.transferId}
          rowHref={(record) => `/ops/travel-rule/${record.transferId}`}
          linkAs={RowLink}
          caption={
            queue
              ? 'Records in review, the one that has waited longest first'
              : 'Travel Rule records, the newest first'
          }
          loading={records.isPending}
          error={
            showsLoadError(records)
              ? {
                  title: 'The records did not load',
                  description: errorMessage(
                    records.error,
                    'Try again in a moment.'
                  ),
                  onRetry: () => void records.refetch(),
                }
              : null
          }
          empty={
            queue
              ? {
                  title: 'Nothing is waiting',
                  description:
                    'A send whose recipient has to be looked at shows up here.',
                }
              : {
                  title: 'No record here',
                  description: 'Each send to an address makes one.',
                  action: filters.filtered ? (
                    <Button variant="outline" onClick={() => filters.reset()}>
                      Clear filters
                    </Button>
                  ) : undefined,
                }
          }
        />
        <CursorPager
          state={filters}
          nextCursor={records.data?.nextCursor}
          loading={records.isPending || records.isPlaceholderData}
          focusTarget={tableId}
          label="Pages of Travel Rule records"
          className="border-t border-border p-4"
        />
      </Card>
    </div>
  )
}
