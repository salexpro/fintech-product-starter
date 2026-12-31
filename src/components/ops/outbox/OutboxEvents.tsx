'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { ShortId, StatusPill, type DataTableColumn } from '@acme/ui'
import { Toolbar } from '~components/ops/Toolbar'
import { isEventType } from '~domain/outbox/events'
import { eventTypeWords } from '~domain/outbox/words'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { formatListTime } from '~components/ops/format'
import { RowLink } from '~components/ops/list-parts'
import { InWords } from '~components/ops/record/parts'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  AGGREGATE_LABELS,
  aggregateLabel,
  OUTBOX_STATUS_PILLS,
  outboxEventsQueryOptions,
  outboxSummaryQueryOptions,
  type OutboxEventSummary,
  type OutboxEventsQuery,
} from './outbox-query'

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

const columns: DataTableColumn<OutboxEventSummary>[] = [
  {
    id: 'type',
    header: 'Event',
    grow: true,
    cell: (event) => (
      <InWords words={eventTypeWords(event.type)} code={event.type} />
    ),
  },
  {
    id: 'record',
    header: 'Record',
    width: '9rem',
    onSmall: 'line',
    cell: (event) => aggregateLabel(event.aggregate.type),
  },
  {
    id: 'recordId',
    header: 'Record id',
    width: '9.5rem',
    hideOnSmall: true,
    cell: (event) => <ShortId value={event.aggregate.id} label="record id" />,
  },
  {
    id: 'status',
    header: 'Status',
    width: '8rem',
    onSmall: 'aside',
    cell: (event) => (
      <StatusPill quiet {...OUTBOX_STATUS_PILLS[event.status]} />
    ),
  },
  {
    id: 'attempts',
    header: 'Attempts',
    numeric: true,
    width: '6.5rem',
    cell: (event) => `${event.attempts} of ${event.maxAttempts}`,
  },
  {
    id: 'created',
    header: 'Added',
    numeric: true,
    width: '8.5rem',
    onSmall: 'line',
    cell: (event) => formatListTime(event.createdAt),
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
  ]
    .map((value) => ({ value, label: eventTypeWords(value) }))
    .sort((one, other) => one.label.localeCompare(other.label, 'en'))

  return (
    <>
      <Toolbar>
        <FilterBar
          state={filters}
          label="Filter events"
          selects={[
            { key: 'status', label: 'Status', options: STATUS_OPTIONS },
            {
              key: 'type',
              label: 'Type',
              options: [{ value: ANY, label: 'Any type' }, ...types],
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
      </Toolbar>
      <RecordTable
        what="events"
        query={events}
        rows={events.data?.events}
        state={filters}
        columns={columns}
        rowKey={(event) => event.eventId}
        rowHref={(event) => `/ops/outbox/${event.eventId}`}
        linkAs={RowLink}
        caption="Events, dead ones first, then the oldest first"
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
    </>
  )
}
