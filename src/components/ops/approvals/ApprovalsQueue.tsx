'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'
import { z } from 'zod'

import {
  AmountDisplay,
  Card,
  DataTable,
  StatusPill,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { amountDisplayOf, formatTime } from '~components/ops/holds/holds-query'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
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

function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const columnsFor = (queue: boolean): DataTableColumn<ApprovalSummary>[] => [
  { id: 'title', header: 'Asked for', cell: (request) => request.title },
  {
    id: 'amount',
    header: 'Amount',
    cell: (request) =>
      request.amount && request.asset ? (
        <AmountDisplay
          value={request.amount}
          {...amountDisplayOf(request.asset)}
        />
      ) : (
        'None'
      ),
  },
  {
    id: 'by',
    header: 'By',
    cell: (request) => (
      <span className="[overflow-wrap:anywhere]">
        {request.requestedBy.name ?? request.requestedBy.id}
      </span>
    ),
  },
  {
    id: 'at',
    header: queue ? 'Waits until' : 'Ended',
    numeric: true,
    cell: (request) =>
      formatTime(
        queue ? request.expiresAt : (request.closedAt ?? request.expiresAt)
      ),
  },
  {
    id: 'state',
    header: 'State',
    cell: (request) => <StatusPill {...APPROVAL_PILLS[request.state]} />,
  },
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
  const requests = useQuery(
    approvalListQueryOptions({
      state,
      ...(filters.cursor ? { cursor: filters.cursor } : {}),
    })
  )
  const tableId = useId()

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        state={filters}
        label="Filter requests"
        selects={[{ key: 'state', label: 'State', options: STATES }]}
      />
      <Card padding="none" className="overflow-hidden">
        {requests.isError && requests.data && (
          <p className="px-4 pt-4 text-body-sm text-fg-muted">
            The requests could not be loaded again. These are the ones loaded
            before.
          </p>
        )}
        <DataTable
          id={tableId}
          columns={columnsFor(queue)}
          rows={requests.data?.approvals ?? []}
          rowKey={(request) => request.id}
          rowHref={(request) => `/ops/approvals/${request.id}`}
          linkAs={RowLink}
          caption={
            queue
              ? 'Requests that wait for a second person, the oldest first'
              : 'Requests that ended, the newest first'
          }
          loading={requests.isPending}
          error={
            showsLoadError(requests)
              ? {
                  title: 'The requests did not load',
                  description: errorMessage(
                    requests.error,
                    'Try again in a moment.'
                  ),
                  onRetry: () => void requests.refetch(),
                }
              : null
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
        <CursorPager
          state={filters}
          nextCursor={requests.data?.nextCursor}
          loading={requests.isPending || requests.isPlaceholderData}
          focusTarget={tableId}
          label="Pages of requests"
          className="border-t border-border p-4"
        />
      </Card>
    </div>
  )
}
