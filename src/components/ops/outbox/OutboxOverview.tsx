'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'

import {
  Card,
  ContentState,
  DataTable,
  Skeleton,
  type DataTableColumn,
} from '@acme/ui'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  outboxSummaryQueryOptions,
  waitedFor,
  type OutboxSummary,
} from './outbox-query'

type TypeRow = OutboxSummary['byType'][number]

const TILES = [
  {
    key: 'dead',
    label: 'Dead',
    hint: 'Used every attempt. Each one holds back its record.',
  },
  {
    key: 'pending',
    label: 'Pending',
    hint: 'Waiting for a drain, or for their next attempt.',
  },
  { key: 'processing', label: 'Processing', hint: 'Held by a worker now.' },
  { key: 'done', label: 'Done', hint: 'Handled. Kept until they are pruned.' },
] as const

const count = (value: number) => value.toLocaleString('en-US')

const typeColumns: DataTableColumn<TypeRow>[] = [
  {
    id: 'type',
    header: 'Event type',
    cell: (row) => (
      <span className="flex flex-col">
        <code className="break-all">{row.type}</code>
        {!row.handled && (
          <span className="text-caption text-fg-muted">
            No handler in this version
          </span>
        )}
      </span>
    ),
  },
  { id: 'dead', header: 'Dead', numeric: true, cell: (row) => count(row.dead) },
  {
    id: 'pending',
    header: 'Pending',
    numeric: true,
    cell: (row) => count(row.pending),
  },
  {
    id: 'processing',
    header: 'Processing',
    numeric: true,
    hideOnSmall: true,
    cell: (row) => count(row.processing),
  },
  {
    id: 'done',
    header: 'Done',
    numeric: true,
    hideOnSmall: true,
    cell: (row) => count(row.done),
  },
]

/**
 * How the outbox stands: events by status, how long the oldest pending
 * one has waited, and the same counts per type. This is where to look
 * before touching anything.
 */
export function OutboxOverview() {
  const summary = useQuery(outboxSummaryQueryOptions())
  const data = summary.data

  return (
    <div className="flex flex-col gap-6">
      <ContentState
        status={
          summary.isPending
            ? 'loading'
            : showsLoadError(summary)
              ? 'error'
              : 'ready'
        }
        minHeight="7rem"
        loadingLabel="Loading the counts"
        loading={<Skeleton className="h-24 w-full" />}
        error={{
          title: 'The counts did not load',
          description: errorMessage(summary.error, 'Try again in a moment.'),
          onRetry: () => void summary.refetch(),
        }}
      >
        {data && (
          <div className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {TILES.map((tile) => (
                <Card key={tile.key} padding="sm" variant="outline">
                  <dt className="text-label text-fg-muted">{tile.label}</dt>
                  <dd
                    className={`text-h3 tabular-nums ${
                      tile.key === 'dead' && data.counts.dead > 0
                        ? 'text-danger-100'
                        : 'text-fg'
                    }`}
                  >
                    {count(data.counts[tile.key])}
                  </dd>
                  <dd className="text-caption text-fg-muted">{tile.hint}</dd>
                </Card>
              ))}
            </dl>
            <p className="text-body-sm text-fg-muted">
              {data.oldestPending ? (
                <>
                  The oldest pending event has waited{' '}
                  {waitedFor(data.oldestPending.ageSeconds)}:{' '}
                  <Link
                    href={`/ops/outbox/${data.oldestPending.eventId}`}
                    className="rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {data.oldestPending.type}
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

      {data && data.byType.length > 0 && (
        <Card padding="none" className="overflow-hidden">
          <DataTable
            columns={typeColumns}
            rows={data.byType}
            rowKey={(row) => row.type}
            caption="Events by type"
            showCaption
            empty={{ title: 'No events yet' }}
          />
        </Card>
      )}
    </div>
  )
}
