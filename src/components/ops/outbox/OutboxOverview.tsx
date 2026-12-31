'use client'

import { useQuery } from '@tanstack/react-query'

import {
  ContentState,
  DataTable,
  Skeleton,
  type DataTableColumn,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { InWords } from '~components/ops/record/parts'
import { TEXT_LINK } from '~components/ops/text-link'
import { eventTypeWords } from '~domain/outbox/words'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  outboxSummaryQueryOptions,
  OUTBOX_STATUS_PILLS,
  waitedFor,
  type OutboxSummary,
} from './outbox-query'

type TypeRow = OutboxSummary['byType'][number]

const TILES = [
  {
    key: 'dead',
    label: 'Dead',
    hint: 'Out of attempts. Each holds back its record.',
  },
  {
    key: 'pending',
    label: 'Pending',
    hint: 'Waiting for their turn, or for the next attempt.',
  },
  { key: 'processing', label: 'Processing', hint: 'Running now.' },
  { key: 'done', label: 'Done', hint: 'Handled, and kept for a while.' },
] as const

const count = (value: number) => value.toLocaleString('en-US')

const typeColumns: DataTableColumn<TypeRow>[] = [
  {
    id: 'type',
    header: 'Event type',
    grow: true,
    cell: (row) => (
      <>
        <InWords words={eventTypeWords(row.type)} code={row.type} />
        {!row.handled && (
          <span className="ml-2 font-normal text-fg-muted">
            Nothing in this version handles it
          </span>
        )}
      </>
    ),
  },
  ...(['dead', 'pending', 'processing', 'done'] as const).map(
    (status): DataTableColumn<TypeRow> => ({
      id: status,
      header: OUTBOX_STATUS_PILLS[status].label,
      numeric: true,
      width: '7rem',
      // Nothing where there is none, so the few that count stand out
      cell: (row) =>
        row[status] > 0 && (
          <span className={status === 'dead' ? 'text-danger-100' : undefined}>
            {count(row[status])}
          </span>
        ),
    })
  ),
]

/**
 * How the outbox stands: events by status, and how long the oldest pending
 * one has waited. This is where to look before touching anything.
 */
export function OutboxOverview() {
  const summary = useQuery(outboxSummaryQueryOptions())
  const data = summary.data

  return (
    <ContentState
      status={
        summary.isPending
          ? 'loading'
          : showsLoadError(summary)
            ? 'error'
            : 'ready'
      }
      minHeight="9.5rem"
      loadingLabel="Loading the counts"
      loading={<Skeleton className="h-28 w-full" />}
      error={{
        title: 'The counts did not load',
        description: errorMessage(summary.error, 'Try again in a moment.'),
        onRetry: () => void summary.refetch(),
      }}
    >
      {data && (
        <div className="flex flex-col gap-3">
          {/* The gaps of the grid are its lines */}
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-border bg-border shadow-card lg:grid-cols-4">
            {TILES.map((tile) => (
              <div
                key={tile.key}
                className="flex flex-col gap-1 bg-surface p-4"
              >
                <dt className="text-body-sm text-fg-muted">{tile.label}</dt>
                <dd
                  className={`text-h3 tabular-nums ${
                    tile.key === 'dead' && data.counts.dead > 0
                      ? 'text-danger-100'
                      : 'text-fg'
                  }`}
                >
                  {count(data.counts[tile.key])}
                </dd>
                <dd className="text-caption text-fg-subtle">{tile.hint}</dd>
              </div>
            ))}
          </dl>
          <p className="text-body-sm text-fg-muted">
            {data.oldestPending ? (
              <>
                The oldest pending event has waited{' '}
                {waitedFor(data.oldestPending.ageSeconds)}:{' '}
                <Link
                  href={`/ops/outbox/${data.oldestPending.eventId}`}
                  className={TEXT_LINK}
                >
                  {eventTypeWords(data.oldestPending.type)}
                </Link>
                .
              </>
            ) : (
              'No event is pending.'
            )}
          </p>
        </div>
      )}
    </ContentState>
  )
}

/** The same counts for each type of event. */
export function OutboxByType() {
  const summary = useQuery(outboxSummaryQueryOptions())
  return (
    <DataTable
      columns={typeColumns}
      rows={summary.data?.byType}
      rowKey={(row) => row.type}
      caption="Events by type"
      loading={summary.isPending}
      error={
        showsLoadError(summary)
          ? {
              title: 'The counts did not load',
              description: errorMessage(
                summary.error,
                'Try again in a moment.'
              ),
              onRetry: () => void summary.refetch(),
            }
          : null
      }
      empty={{ title: 'No events yet' }}
    />
  )
}
