'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'

import type { DataTableColumn } from '@acme/ui'
import { RecordTable } from '~components/data/RecordTable'
import { formatListTime } from '~components/ops/format'
import { durationInWords } from '~domain/shared/time-words'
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
    // The messages open under the title, so its row can grow
    id: 'title',
    header: 'What',
    nowrap: false,
    cell: (row) => (
      <div className="flex flex-col gap-1">
        <span className="font-medium">{row.title}</span>
        <AlertMessages messages={row.messages} />
      </div>
    ),
  },
  {
    id: 'opened',
    header: 'Found',
    numeric: true,
    width: '8.5rem',
    cell: (row) => formatListTime(row.openedAt),
  },
  {
    id: 'lasted',
    header: 'Open for',
    numeric: true,
    width: '7rem',
    cell: lasted,
  },
  {
    id: 'taken',
    header: 'Who was on it',
    width: '10rem',
    cell: ({ taken }) => taken && (taken.by.name ?? taken.by.id),
  },
]

/** What was wrong and is not any more, the newest first. */
export function PastAlerts() {
  const pages = useUrlState(pastPages)
  const query = useQuery({
    ...pastAlertsQueryOptions(pages.cursor ?? undefined),
    placeholderData: keepPreviousData,
    // One that ends while the page is open moves here
    refetchInterval: ALERTS_REFETCH_MS,
  })
  return (
    <RecordTable
      what="past alerts"
      query={query}
      rows={query.data?.alerts}
      state={pages}
      columns={columns}
      rowKey={(row) => row.id}
      caption="Past alerts, the newest first"
      empty={{
        title: 'No past alerts',
        description: 'An alert moves here once its problem is gone.',
      }}
    />
  )
}
