'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useId } from 'react'
import { z } from 'zod'

import {
  DataTable,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type DataTableColumn,
} from '@acme/ui'
import {
  BREAK_STATES,
  BREAK_TYPE_LABELS,
  BREAK_TYPES,
  type BreakType,
} from '~domain/reconciliation/break'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { RowLink } from '~components/ops/orders/record-parts'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import { ImportNotice, Usd } from './parts'
import {
  BREAK_PILLS,
  breaksQueryOptions,
  dayPill,
  formatDay,
  formatUtc,
  statementsQueryOptions,
  type ReconBreakSummary,
  type ReconStatementSummary,
} from './recon-query'

const VIEWS = ['days', 'breaks'] as const
type View = (typeof VIEWS)[number]
const VIEW_LABELS = { days: 'Days', breaks: 'Breaks' } as const

/** Which list is shown, in the query string. */
export const reconView = defineUrlState({
  view: z.enum(VIEWS).default('days'),
})
const dayPages = defineUrlState({})
export const breakFilters = defineUrlState({
  state: z.enum(BREAK_STATES).default('open'),
  type: z
    .enum(['any', ...BREAK_TYPES] as ['any', ...BreakType[]])
    .default('any'),
})

const dayColumns: DataTableColumn<ReconStatementSummary>[] = [
  {
    id: 'day',
    header: 'Day',
    nowrap: true,
    cell: (row) => formatDay(row.periodStart),
  },
  {
    id: 'status',
    header: 'Outcome',
    cell: (row) => {
      const pill = dayPill(row)
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
  {
    id: 'bank',
    header: 'Bank',
    numeric: true,
    cell: (row) => <Usd value={row.proof.bank} />,
  },
  {
    id: 'ledger',
    header: 'Ledger',
    numeric: true,
    cell: (row) => <Usd value={row.proof.ledger} />,
  },
  {
    id: 'difference',
    header: 'Difference',
    numeric: true,
    cell: (row) => <Usd value={row.proof.difference} plus />,
  },
]

const breakColumns: DataTableColumn<ReconBreakSummary>[] = [
  { id: 'type', header: 'What', cell: (row) => row.typeLabel },
  {
    id: 'difference',
    header: 'Difference',
    numeric: true,
    cell: (row) => <Usd value={row.difference} plus />,
  },
  {
    id: 'day',
    header: 'Booked',
    numeric: true,
    cell: (row) => formatDay(row.bookedAt),
  },
  {
    id: 'opened',
    header: 'Found',
    numeric: true,
    cell: (row) => formatUtc(row.openedAt),
  },
  {
    id: 'state',
    header: 'State',
    cell: (row) => {
      const pill = BREAK_PILLS[row.state]
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
]

const errorOf = (
  query: { error: unknown; refetch: () => unknown },
  what: string
) => ({
  title: `The ${what} did not load`,
  description: errorMessage(query.error, 'Try again in a moment.'),
  onRetry: () => void query.refetch(),
})

function Days() {
  const pages = useUrlState(dayPages)
  const tableId = useId()
  const query = useQuery({
    ...statementsQueryOptions(pages.cursor),
    placeholderData: keepPreviousData,
  })
  const status = query.data?.import
  return (
    <div className="flex flex-col">
      {status && (
        <div className="flex flex-col gap-3 px-4 pt-2 pb-4">
          <ImportNotice status={status} />
          <p className="text-body-sm text-fg-muted">
            {status.coveredTo
              ? `Statements cover everything before ${formatUtc(status.coveredTo)}.`
              : 'No statement has come yet. The first one covers the first full day.'}{' '}
            {status.notCovered === 0
              ? 'No movement in the ledger is newer.'
              : status.notCovered === 1
                ? '1 newer movement in the ledger is not on a statement yet.'
                : `${status.notCovered} newer movements in the ledger are not on a statement yet.`}
          </p>
        </div>
      )}
      <DataTable
        id={tableId}
        columns={dayColumns}
        rows={query.data?.statements}
        rowKey={(row) => row.id}
        rowHref={(row) => `/ops/reconciliation/days/${row.id}`}
        linkAs={RowLink}
        caption="Days of the bank account in UTC, the newest first"
        loading={query.isPending}
        error={showsLoadError(query) ? errorOf(query, 'days') : null}
        empty={{
          title: 'No day to compare yet',
          description:
            'A day shows up here once it is over and the bank has published its statement.',
        }}
      />
      <CursorPager
        state={pages}
        nextCursor={query.data?.nextCursor}
        loading={query.isPending || query.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of days"
        className="border-t border-border p-4 empty:hidden"
      />
    </div>
  )
}

const EMPTY = {
  open: {
    title: 'No break is open',
    description:
      'Everything the bank and the ledger booked agrees, or is still within its time to arrive.',
  },
  cleared: {
    title: 'No break has cleared',
    description: 'A break clears when its missing side comes and matches.',
  },
  resolved: {
    title: 'No break was resolved',
    description: 'A break an admin ends with a reason shows up here.',
  },
} as const

function Breaks() {
  const filters = useUrlState(breakFilters)
  const { state, type } = filters.values
  const tableId = useId()
  const query = useQuery({
    ...breaksQueryOptions({
      state,
      ...(type === 'any' ? {} : { type }),
      ...(filters.cursor ? { cursor: filters.cursor } : {}),
    }),
    placeholderData: keepPreviousData,
  })
  return (
    <div className="flex flex-col">
      <div className="px-4 pt-2 pb-4">
        <FilterBar
          state={filters}
          label="Filter breaks"
          selects={[
            {
              key: 'state',
              label: 'State',
              options: BREAK_STATES.map((value) => ({
                value,
                label: BREAK_PILLS[value].label,
              })),
            },
            {
              key: 'type',
              label: 'What',
              options: [
                { value: 'any', label: 'Anything' },
                ...BREAK_TYPES.map((value) => ({
                  value,
                  label: BREAK_TYPE_LABELS[value],
                })),
              ],
            },
          ]}
        />
      </div>
      <DataTable
        id={tableId}
        columns={breakColumns}
        rows={query.data?.breaks}
        rowKey={(row) => row.id}
        rowHref={(row) => `/ops/reconciliation/breaks/${row.id}`}
        linkAs={RowLink}
        caption={
          state === 'open'
            ? 'Open breaks, the longest wait first'
            : 'Breaks that have ended, the newest first'
        }
        loading={query.isPending}
        error={showsLoadError(query) ? errorOf(query, 'breaks') : null}
        empty={
          type === 'any'
            ? EMPTY[state]
            : {
                title: 'No break matches',
                description: 'Try other filters, or clear them.',
              }
        }
      />
      <CursorPager
        state={filters}
        nextCursor={query.data?.nextCursor}
        loading={query.isPending || query.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of breaks"
        className="border-t border-border p-4 empty:hidden"
      />
    </div>
  )
}

/** The days of the bank account, and the breaks, in two tabs. */
export function ReconciliationView() {
  const views = useUrlState(reconView)
  return (
    <Tabs
      value={views.values.view}
      onValueChange={(value) => views.set({ view: value as View })}
    >
      <div className="px-4 pt-4">
        <TabsList aria-label="What to look at">
          {VIEWS.map((view) => (
            <TabsTrigger key={view} value={view}>
              {VIEW_LABELS[view]}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <TabsContent value="days" className="mt-2">
        <Days />
      </TabsContent>
      <TabsContent value="breaks" className="mt-2">
        <Breaks />
      </TabsContent>
    </Tabs>
  )
}
