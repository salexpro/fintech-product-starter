'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useId } from 'react'

import { DataTable, type DataTableColumn } from '@acme/ui'
import { CursorPager } from '~components/data/CursorPager'
import { formatTime } from '~components/ops/holds/holds-query'
import { durationInWords } from '~domain/shared/time-words'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import { AlertMessages } from './AlertMessages'
import {
  ALERTS_REFETCH_MS,
  pastAlertsQueryOptions,
  type Alert,
} from './alerts-query'

const pastPages = defineUrlState({})

const lasted = ({ openedAt, closedAt }: Alert) =>
  closedAt ? durationInWords(Date.parse(closedAt) - Date.parse(openedAt)) : ''

const columns: DataTableColumn<Alert>[] = [
  {
    id: 'title',
    header: 'What',
    cell: (row) => (
      <div className="flex flex-col gap-2">
        <span className="font-medium">{row.title}</span>
        <AlertMessages messages={row.messages} />
      </div>
    ),
  },
  {
    id: 'opened',
    header: 'Found',
    nowrap: true,
    cell: (row) => formatTime(row.openedAt),
  },
  { id: 'lasted', header: 'Open for', nowrap: true, cell: lasted },
  {
    id: 'taken',
    header: 'Who was on it',
    hideOnSmall: true,
    cell: (row) =>
      row.taken ? (row.taken.by.name ?? row.taken.by.id) : 'Nobody',
  },
]

/** What was wrong and is not any more, the newest first. */
export function PastAlerts() {
  const pages = useUrlState(pastPages)
  const tableId = useId()
  const query = useQuery({
    ...pastAlertsQueryOptions(pages.cursor ?? undefined),
    placeholderData: keepPreviousData,
    // One that ends while the page is open moves here
    refetchInterval: ALERTS_REFETCH_MS,
  })
  return (
    <>
      <DataTable
        id={tableId}
        columns={columns}
        rows={query.data?.alerts}
        rowKey={(row) => row.id}
        caption="Alerts that are over, the newest first"
        loading={query.isPending}
        error={
          showsLoadError(query)
            ? {
                title: 'The past alerts did not load',
                description: errorMessage(
                  query.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void query.refetch(),
              }
            : null
        }
        empty={{
          title: 'Nothing has been wrong yet',
          description: 'An alert moves here once its problem is gone.',
        }}
      />
      <CursorPager
        state={pages}
        nextCursor={query.data?.nextCursor}
        loading={query.isPending || query.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of past alerts"
        className="border-t border-border p-4 empty:hidden"
      />
    </>
  )
}
