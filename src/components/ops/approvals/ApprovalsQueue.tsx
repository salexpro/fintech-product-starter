'use client'

import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { StatusPill, type DataTableColumn } from '@acme/ui'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import {
  amountDisplayOf,
  formatListTime,
  formatTime,
} from '~components/ops/format'
import { CustomerName, RowLink, Waited } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/ListPage'
import { customerTransfersHref } from '~components/ops/transfers/transfers-query'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  APPROVAL_PILLS,
  approvalListQueryOptions,
  type ApprovalSummary,
} from './approvals-query'

const approvalFilters = defineUrlState({
  state: z.enum(['pending', 'closed']).default('pending'),
})

const STATES = [
  { value: 'pending', label: 'Waiting' },
  { value: 'closed', label: 'Ended' },
] as const

const columnsFor = (queue: boolean): DataTableColumn<ApprovalSummary>[] => [
  {
    id: 'title',
    header: 'Asked for',
    grow: true,
    cell: (request) => request.title,
  },
  {
    id: 'amount',
    header: 'Amount',
    width: '9rem',
    unit: 'ACUSD',
    amount: ({ amount, asset }) =>
      amount && asset ? { value: amount, ...amountDisplayOf(asset) } : null,
  },
  {
    // The customer, or the user whose roles would change
    id: 'about',
    header: 'About',
    width: '9rem',
    onSmall: 'line',
    cell: ({ customerId, aboutName }) =>
      customerId ? (
        <CustomerName
          id={customerId}
          name={aboutName}
          href={customerTransfersHref(customerId)}
        />
      ) : (
        aboutName
      ),
  },
  {
    id: 'by',
    header: 'Asked by',
    width: '9rem',
    cell: ({ requestedBy }) => requestedBy.name ?? requestedBy.id,
  },
  ...(queue
    ? ([
        {
          id: 'waiting',
          header: 'Waiting',
          numeric: true,
          width: '7rem',
          cell: ({ requestedAt }) => <Waited since={requestedAt} />,
        },
        {
          id: 'until',
          header: 'Waits until',
          numeric: true,
          width: '8.5rem',
          cell: ({ expiresAt }) => (
            <time dateTime={expiresAt} title={formatTime(expiresAt)}>
              {formatListTime(expiresAt)}
            </time>
          ),
        },
      ] satisfies DataTableColumn<ApprovalSummary>[])
    : ([
        {
          id: 'state',
          header: 'State',
          width: '7.5rem',
          onSmall: 'aside',
          cell: ({ state }) => <StatusPill {...APPROVAL_PILLS[state]} />,
        },
        {
          id: 'ended',
          header: 'Ended',
          numeric: true,
          width: '8.5rem',
          onSmall: 'line',
          cell: ({ closedAt, expiresAt }) =>
            formatListTime(closedAt ?? expiresAt),
        },
      ] satisfies DataTableColumn<ApprovalSummary>[])),
]

/**
 * The requests for a second person, a page at a time: the ones that wait
 * with the oldest on top, or the ones that ended. The filter and the
 * page are kept in the query string.
 */
export function ApprovalsQueue() {
  const filters = useUrlState(approvalFilters)
  const { state } = filters.values
  const queue = state === 'pending'
  const requests = useQuery({
    ...approvalListQueryOptions({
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
          label="Filter requests"
          selects={[{ key: 'state', label: 'State', options: STATES }]}
        />
      </Toolbar>
      <RecordTable
        what="requests"
        query={requests}
        rows={requests.data?.approvals}
        state={filters}
        columns={columnsFor(queue)}
        rowKey={(request) => request.id}
        rowHref={(request) => `/ops/approvals/${request.id}`}
        linkAs={RowLink}
        caption={
          queue
            ? 'Requests that wait for a second person, the oldest first'
            : 'Requests that ended, the newest first'
        }
        empty={
          queue
            ? {
                title: 'Nothing is waiting',
                description:
                  'What someone asks a second person to approve shows up here.',
              }
            : {
                title: 'No request has ended yet',
                description:
                  'Approved, declined and withdrawn requests are kept here.',
              }
        }
      />
    </>
  )
}
