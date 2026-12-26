'use client'

import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { Button, shortenId, StatusPill, type DataTableColumn } from '@acme/ui'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { RowLink, Waited } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/ListPage'
import { TRAVEL_RULE_STATE_LABELS } from '~domain/travel-rule/ops-gate'
import { TRAVEL_RULE_STATES } from '~domain/travel-rule/record'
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

type Column = DataTableColumn<TravelRuleSummary>

const amount: Column = {
  id: 'amount',
  header: 'Amount',
  width: '10rem',
  unit: 'ACUSD',
  amount: (record) => ({
    value: record.amount,
    ...amountDisplayOf(record.asset),
  }),
}
const customer: Column = {
  // By name only to a role that decides records, and by id to the others
  id: 'customer',
  header: 'Customer',
  width: '10rem',
  onSmall: 'line',
  cell: ({ customerId, customerName }) =>
    customerName === null ? (
      <code title={customerId}>{shortenId(customerId)}</code>
    ) : (
      <span title={customerId}>{customerName}</span>
    ),
}

/**
 * In the queue: why each waits, which says of the wallet what matters
 * then, and for how long. Elsewhere: whose wallet it is, and the state.
 */
const columnsFor = (queue: boolean): Column[] =>
  queue
    ? [
        amount,
        customer,
        {
          id: 'reason',
          header: 'Why',
          grow: true,
          cell: (record) => record.reviewLabel,
        },
        {
          id: 'waiting',
          header: 'Waiting',
          numeric: true,
          width: '7rem',
          cell: ({ reviewAt, createdAt }) => (
            <Waited since={reviewAt ?? createdAt} />
          ),
        },
      ]
    : [
        amount,
        customer,
        { id: 'wallet', header: 'Wallet', grow: true, cell: holderWords },
        {
          id: 'state',
          header: 'State',
          width: '8rem',
          onSmall: 'aside',
          cell: (record) => <StatusPill {...travelRulePill(record.state)} />,
        },
        {
          id: 'made',
          header: 'Made',
          numeric: true,
          width: '8.5rem',
          onSmall: 'line',
          cell: (record) => formatListTime(record.createdAt),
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
  const records = useQuery({
    ...travelRuleListQueryOptions({
      state,
      ...(filters.cursor ? { cursor: filters.cursor } : {}),
    }),
    // The page before stays while the next one loads. A list in another
    // state does not: its rows have other columns
    placeholderData: (before, beforeQuery) =>
      beforeQuery?.queryKey[2]?.params?.query?.state === state
        ? before
        : undefined,
  })

  return (
    <>
      <Toolbar>
        <FilterBar
          state={filters}
          label="Filter Travel Rule records"
          selects={[{ key: 'state', label: 'State', options: STATES }]}
        />
      </Toolbar>
      <RecordTable
        what="records"
        query={records}
        rows={records.data?.records}
        state={filters}
        columns={columnsFor(queue)}
        rowKey={(record) => record.transferId}
        rowHref={(record) => `/ops/travel-rule/${record.transferId}`}
        linkAs={RowLink}
        caption={
          queue
            ? 'Records in review, the one that has waited longest first'
            : 'Travel Rule records, the newest first'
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
                    Back to the queue
                  </Button>
                ) : undefined,
              }
        }
      />
    </>
  )
}
