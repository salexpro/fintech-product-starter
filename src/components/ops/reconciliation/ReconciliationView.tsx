'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import {
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type DataTableColumn,
} from '@acme/ui'
import { Toolbar } from '~components/ops/Toolbar'
import {
  BREAK_STATES,
  BREAK_TYPE_LABELS,
  BREAK_TYPES,
  type BreakType,
} from '~domain/reconciliation/break'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { RowLink, Waited } from '~components/ops/list-parts'
import { defineUrlState, useUrlState } from '~lib/url-state'

import { ImportNotice, Usd, usdAmount } from './parts'
import {
  BREAK_PILLS,
  breaksQueryOptions,
  dayPill,
  formatDay,
  formatUtc,
  isZero,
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
    width: '9rem',
    cell: (row) => formatDay(row.periodStart),
  },
  {
    id: 'status',
    header: 'Outcome',
    grow: true,
    onSmall: 'aside',
    cell: (row) => <StatusPill quiet {...dayPill(row)} />,
  },
  {
    id: 'bank',
    header: 'Bank',
    width: '9rem',
    amount: (row) => usdAmount(row.proof.bank),
  },
  {
    id: 'ledger',
    header: 'Ledger',
    width: '9rem',
    amount: (row) => usdAmount(row.proof.ledger),
  },
  {
    // Nothing where the two agree: a column of zeros hides the one that is not
    id: 'difference',
    header: 'Difference',
    width: '9rem',
    amount: (row) =>
      isZero(row.proof.difference)
        ? null
        : usdAmount(row.proof.difference, 'always'),
  },
]

const breakColumns = (open: boolean): DataTableColumn<ReconBreakSummary>[] => [
  { id: 'type', header: 'What', grow: true, cell: (row) => row.typeLabel },
  {
    id: 'difference',
    header: 'Difference',
    width: '9rem',
    amount: (row) => usdAmount(row.difference, 'always'),
  },
  {
    id: 'day',
    header: 'Booked',
    numeric: true,
    width: '9rem',
    cell: (row) => formatDay(row.bookedAt),
  },
  ...(open
    ? ([
        {
          id: 'waiting',
          header: 'Waiting',
          numeric: true,
          width: '8rem',
          cell: (row) => <Waited since={row.openedAt} />,
        },
      ] satisfies DataTableColumn<ReconBreakSummary>[])
    : ([
        {
          id: 'found',
          header: 'Found',
          numeric: true,
          width: '9rem',
          cell: (row) => formatDay(row.openedAt),
        },
        {
          id: 'reason',
          header: 'How it ended',
          width: '14rem',
          cell: (row) => row.reasonLabel ?? BREAK_PILLS[row.state].label,
        },
      ] satisfies DataTableColumn<ReconBreakSummary>[])),
]

/** The page of days in the URL. What it says of the import is said above it. */
function useDays() {
  const pages = useUrlState(dayPages)
  const query = useQuery({
    ...statementsQueryOptions(pages.cursor),
    placeholderData: keepPreviousData,
  })
  return { pages, query }
}

/** How far the statements have come, in a sentence or two. */
function Covered() {
  const status = useDays().query.data?.import
  if (!status) return null
  const { coveredTo, notCovered } = status
  return (
    <p className="text-body-sm text-fg-muted sm:text-right sm:leading-10">
      {coveredTo
        ? `Statements until ${formatUtc(coveredTo)}.`
        : 'No statement has come yet. The first one covers the first full day.'}
      {notCovered > 0 &&
        ` ${notCovered} newer ${notCovered === 1 ? 'movement is' : 'movements are'} not on one yet.`}
    </p>
  )
}

function ImportProblem() {
  const status = useDays().query.data?.import
  return status?.problem ? <ImportNotice status={status} /> : null
}

function Days() {
  const { pages, query } = useDays()
  return (
    <RecordTable
      what="days"
      query={query}
      rows={query.data?.statements}
      state={pages}
      columns={dayColumns}
      rowKey={(row) => row.id}
      rowHref={(row) => `/ops/reconciliation/days/${row.id}`}
      linkAs={RowLink}
      caption="Days of the bank account in UTC, the newest first"
      empty={{
        title: 'No day to compare yet',
        description:
          'A day shows up here once it is over and the bank has published its statement.',
      }}
    />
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

function BreakFilters() {
  return (
    <FilterBar
      state={useUrlState(breakFilters)}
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
          label: 'Kind',
          options: [
            { value: 'any', label: 'Any kind' },
            ...BREAK_TYPES.map((value) => ({
              value,
              label: BREAK_TYPE_LABELS[value],
            })),
          ],
        },
      ]}
    />
  )
}

/** The page of breaks in the URL. What they come to is said above it. */
function useBreaks() {
  const filters = useUrlState(breakFilters)
  const { state, type } = filters.values
  const query = useQuery({
    ...breaksQueryOptions({
      state,
      ...(type === 'any' ? {} : { type }),
      ...(filters.cursor ? { cursor: filters.cursor } : {}),
    }),
    placeholderData: keepPreviousData,
  })
  return { filters, query }
}

/**
 * What the open breaks come to, as the overview says it. When some are above
 * zero and some below, also with their signs, as the days add them up.
 */
function OpenBreaks() {
  const { filters, query } = useBreaks()
  const open = query.data?.open
  if (filters.filtered || !open || open.breaks === 0) return null
  const { breaks, amount, net } = open
  const oneWay = net.replace('-', '') === amount
  return (
    <p className="text-body-sm text-fg-muted">
      <Usd value={amount} /> in {breaks} open{' '}
      {breaks === 1 ? 'break' : 'breaks'}
      {!oneWay && (
        <>
          , <Usd value={net} plus /> net
        </>
      )}
    </p>
  )
}

function Breaks() {
  const { filters, query } = useBreaks()
  const { state, type } = filters.values
  return (
    <RecordTable
      what="breaks"
      query={query}
      rows={query.data?.breaks}
      state={filters}
      columns={breakColumns(state === 'open')}
      rowKey={(row) => row.id}
      rowHref={(row) => `/ops/reconciliation/breaks/${row.id}`}
      linkAs={RowLink}
      caption={
        state === 'open'
          ? 'Open breaks, the longest wait first'
          : 'Breaks that have ended, the newest first'
      }
      empty={
        type === 'any'
          ? EMPTY[state]
          : {
              title: 'No break matches',
              description: 'Try other filters, or clear them.',
            }
      }
    />
  )
}

/** The days of the bank account, and the breaks, in two tabs. */
export function ReconciliationView() {
  const views = useUrlState(reconView)
  const { view } = views.values
  return (
    <Tabs
      value={view}
      onValueChange={(value) => views.set({ view: value as View })}
    >
      <Toolbar
        tabs={
          <TabsList aria-label="What to look at">
            {VIEWS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {VIEW_LABELS[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        }
        below={view === 'days' ? <ImportProblem /> : <OpenBreaks />}
      >
        {view === 'days' ? <Covered /> : <BreakFilters />}
      </Toolbar>
      <TabsContent value="days" className="mt-0">
        <Days />
      </TabsContent>
      <TabsContent value="breaks" className="mt-0">
        <Breaks />
      </TabsContent>
    </Tabs>
  )
}
