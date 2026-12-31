'use client'

import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { Button, StatusPill, type DataTableColumn } from '@acme/ui'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { CustomerName, RowLink, Waited } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/Toolbar'
import { HOLD_OPS_COPY } from '~domain/compliance/hold-copy'
import { HOLD_REASONS } from '~domain/compliance/holds'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  DIRECTION_LABELS,
  HOLD_STATE_PILLS,
  holdListQueryOptions,
  type HoldListFilter,
  type HoldSummary,
} from './holds-query'

/** The lists of holds, by state, as the filter offers them. */
const STATES = [
  { value: 'open', label: 'Open' },
  { value: 'decided', label: 'Decided' },
  { value: 'released', label: 'Released' },
  { value: 'rejected', label: 'Rejected' },
] as const satisfies readonly { value: HoldListFilter; label: string }[]

/** Every reason, in the words ops reads, and every reason at once. */
const REASONS = [
  { value: 'any', label: 'Any reason' },
  ...HOLD_REASONS.map((reason) => ({
    value: reason,
    label: HOLD_OPS_COPY[reason].label,
  })),
]

/** The filters of the holds list, kept in the query string. */
export const holdFilters = defineUrlState({
  state: z
    .enum(STATES.map(({ value }) => value) as [HoldListFilter])
    .default('open'),
  reason: z.enum(['any', ...HOLD_REASONS] as const).default('any'),
})

/** What a list says above its rows, and when it has none. */
function wordsFor(state: HoldListFilter, narrowed: boolean) {
  const open = state === 'open'
  return {
    caption: open
      ? 'Open holds, the one that has waited longest first'
      : 'Decided holds, the latest decision first',
    empty: narrowed
      ? {
          title: 'No hold matches these filters',
          description: 'Try another state or reason.',
        }
      : open
        ? {
            title: 'Nothing is waiting',
            description: 'A movement that a check flags shows up here.',
          }
        : {
            title: 'Nothing was decided yet',
            description: 'Holds that were released or rejected show up here.',
          },
  }
}

/** The open ones say how long each has waited, and not that it is open. */
const columnsFor = (open: boolean): DataTableColumn<HoldSummary>[] => [
  {
    id: 'amount',
    header: 'Amount',
    width: '9rem',
    unit: 'ACUSD',
    amount: (hold) => ({ value: hold.amount, ...amountDisplayOf(hold.asset) }),
  },
  {
    id: 'direction',
    header: 'Direction',
    width: '6.5rem',
    onSmall: 'line',
    // The decided ones have a column more, and the reason needs the room
    wideOnly: !open,
    cell: (hold) => DIRECTION_LABELS[hold.direction],
  },
  {
    id: 'customer',
    header: 'Customer',
    width: '9rem',
    onSmall: 'line',
    cell: ({ customerId, customerName }) => (
      <CustomerName id={customerId} name={customerName} />
    ),
  },
  {
    id: 'reason',
    header: 'Why',
    grow: true,
    cell: (hold) => hold.reasonLabel,
  },
  ...(open
    ? ([
        {
          id: 'waiting',
          header: 'Waiting',
          numeric: true,
          width: '7rem',
          cell: (hold) => <Waited since={hold.openedAt} />,
        },
      ] satisfies DataTableColumn<HoldSummary>[])
    : ([
        {
          id: 'state',
          header: 'State',
          width: '7.5rem',
          onSmall: 'aside',
          cell: (hold) => (
            <StatusPill quiet {...HOLD_STATE_PILLS[hold.state]} />
          ),
        },
        {
          id: 'decided',
          header: 'Decided',
          numeric: true,
          width: '8.5rem',
          onSmall: 'line',
          cell: (hold) => formatListTime(hold.decidedAt ?? hold.openedAt),
        },
      ] satisfies DataTableColumn<HoldSummary>[])),
]

/**
 * The holds, a page at a time: the ones that wait for a person first,
 * and the decided ones by state. A filter bar narrows them by state and
 * reason, and keeps both in the query string with the page's cursor, so
 * a list can be shared as a link and Back returns to the one before.
 * Each row links to the hold, where it is decided.
 */
export function HoldsQueue() {
  const filters = useUrlState(holdFilters)
  const { state, reason } = filters.values
  const holds = useQuery(
    holdListQueryOptions({
      state,
      reason: reason === 'any' ? null : reason,
      cursor: filters.cursor,
    })
  )
  const { caption, empty } = wordsFor(state, reason !== 'any')

  return (
    <>
      <Toolbar>
        <FilterBar
          state={filters}
          label="Filter holds"
          selects={[
            { key: 'state', label: 'State', options: STATES },
            { key: 'reason', label: 'Reason', options: REASONS },
          ]}
        />
      </Toolbar>
      <RecordTable
        what="holds"
        query={holds}
        rows={holds.data?.holds}
        state={filters}
        columns={columnsFor(state === 'open')}
        rowKey={(hold) => hold.id}
        rowHref={(hold) => `/ops/holds/${hold.id}`}
        linkAs={RowLink}
        caption={caption}
        empty={{
          ...empty,
          action: filters.filtered ? (
            <Button variant="outline" onClick={() => filters.reset()}>
              Clear filters
            </Button>
          ) : undefined,
        }}
      />
    </>
  )
}
