'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'
import { z } from 'zod'

import {
  DataTable,
  StatusPill,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { isEventType } from '~domain/outbox/events'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { formatTime } from '~components/ops/holds/holds-query'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  AGGREGATE_LABELS,
  aggregateLabel,
  OUTBOX_STATUS_PILLS,
  outboxEventsQueryOptions,
  outboxSummaryQueryOptions,
  shortId,
  type OutboxEventSummary,
  type OutboxEventsQuery,
} from './outbox-query'
import { Code } from '~components/ops/Code'

const STATUS_OPTIONS = [
  { value: 'unfinished', label: 'Not done' },
  { value: 'dead', label: 'Dead' },
  { value: 'pending', label: 'Pending' },
  { value: 'processing', label: 'Processing' },
  { value: 'done', label: 'Done' },
  { value: 'all', label: 'All' },
] as const

type ListStatus = (typeof STATUS_OPTIONS)[number]['value']

const ANY = 'any'

/** The filters of the list, kept in the query string. */
export const outboxEventFilters = defineUrlState({
  status: z
    .enum(
      STATUS_OPTIONS.map((option) => option.value) as [
        ListStatus,
        ...ListStatus[],
      ]
    )
    .default('unfinished'),
  type: z
    .string()
    .refine((value) => value === ANY || isEventType(value))
    .default(ANY),
  aggregateType: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,63}$/)
    .default(ANY),
  aggregateId: z
    .string()
    .trim()
    .max(200)
    .regex(/^[A-Za-z0-9_.:-]*$/)
    .default(''),
})

const AGGREGATE_OPTIONS = [
  { value: ANY, label: 'Any record' },
  ...Object.entries(AGGREGATE_LABELS).map(([value, label]) => ({
    value,
    label,
  })),
]

/** A row link that moves on the client, as the app's other links do. */
function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const columns: DataTableColumn<OutboxEventSummary>[] = [
  {
    id: 'type',
    header: 'Event',
    cell: (event) => <Code>{event.type}</Code>,
  },
  {
    id: 'record',
    header: 'Record',
    cell: (event) => (
      <span>
        {aggregateLabel(event.aggregate.type)}{' '}
        <code title={event.aggregate.id}>{shortId(event.aggregate.id)}</code>
      </span>
    ),
  },
  {
    id: 'status',
    header: 'Status',
    cell: (event) => {
      const pill = OUTBOX_STATUS_PILLS[event.status]
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
  {
    id: 'attempts',
    header: 'Attempts',
    numeric: true,
    cell: (event) => `${event.attempts} of ${event.maxAttempts}`,
  },
  {
    id: 'created',
    header: 'Appended',
    numeric: true,
    hideOnSmall: true,
    cell: (event) => formatTime(event.createdAt),
  },
]

/**
 * The outbox's events, dead ones first, then the oldest first, a page
 * at a time. The filters and the page are in the URL. Each row links
 * to the event, where a dead one can be requeued.
 */
export function OutboxEvents() {
  const filters = useUrlState(outboxEventFilters)
  const { status, type, aggregateType, aggregateId } = filters.values
  const summary = useQuery(outboxSummaryQueryOptions())
  const tableId = useId()

  const query: OutboxEventsQuery = {
    ...(status !== 'unfinished' ? { status } : {}),
    ...(type !== ANY ? { type } : {}),
    ...(aggregateType !== ANY ? { aggregateType } : {}),
    ...(aggregateId !== '' ? { aggregateId } : {}),
    ...(filters.cursor ? { cursor: filters.cursor } : {}),
  }
  // The page before stays on screen while the next one loads
  const events = useQuery({
    ...outboxEventsQueryOptions(query),
    placeholderData: keepPreviousData,
  })

  // The types this version handles, and the one in the URL if it is not
  const types = [
    ...new Set([
      ...(summary.data?.handlerTypes ?? []),
      ...(type === ANY ? [] : [type]),
    ]),
  ].sort()

  return (
    <div className="flex flex-col gap-4">
      <div className="px-4 pt-4 sm:px-6">
        <FilterBar
          state={filters}
          label="Filter events"
          selects={[
            { key: 'status', label: 'Status', options: STATUS_OPTIONS },
            {
              key: 'type',
              label: 'Type',
              options: [
                { value: ANY, label: 'Any type' },
                ...types.map((value) => ({ value, label: value })),
              ],
            },
            {
              key: 'aggregateType',
              label: 'Record',
              options: AGGREGATE_OPTIONS,
            },
          ]}
          search={{
            key: 'aggregateId',
            label: 'Record id',
            hint: 'The id of one record, in full.',
            invalidMessage: 'An id has letters, digits and dashes only.',
          }}
        />
      </div>
      {events.isError && events.data && (
        <p className="px-4 text-body-sm text-fg-muted sm:px-6">
          The events could not be loaded again. These are the ones loaded
          before.
        </p>
      )}
      <DataTable
        id={tableId}
        columns={columns}
        rows={events.data?.events}
        rowKey={(event) => event.eventId}
        rowHref={(event) => `/ops/outbox/${event.eventId}`}
        linkAs={RowLink}
        caption="Events, dead ones first, then the oldest first"
        loading={events.isPending}
        error={
          showsLoadError(events)
            ? {
                title: 'The events did not load',
                description: errorMessage(
                  events.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void events.refetch(),
              }
            : null
        }
        empty={
          filters.filtered
            ? {
                title: 'No event matches these filters',
                description: 'Clear the filters to see every event.',
              }
            : {
                title: 'Nothing is waiting',
                description:
                  'Every event has been handled. A dead or pending one shows up here.',
              }
        }
      />
      <CursorPager
        state={filters}
        nextCursor={events.data?.nextCursor}
        loading={events.isPending || events.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of events"
        className="px-4 pb-4 sm:px-6"
      />
    </div>
  )
}
