'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'
import { z } from 'zod'

import {
  AmountDisplay,
  Button,
  Card,
  DataTable,
  StatusPill,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { HOLD_OPS_COPY } from '~domain/compliance/hold-copy'
import { HOLD_REASONS } from '~domain/compliance/holds'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  amountDisplayOf,
  DIRECTION_LABELS,
  formatTime,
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

/** A row link that moves on the client, as the app's other links do. */
function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const columnsFor = (state: HoldListFilter): DataTableColumn<HoldSummary>[] => [
  {
    id: 'amount',
    header: 'Amount',
    cell: (hold) => (
      <AmountDisplay value={hold.amount} {...amountDisplayOf(hold.asset)} />
    ),
  },
  {
    id: 'direction',
    header: 'Direction',
    cell: (hold) => DIRECTION_LABELS[hold.direction],
  },
  { id: 'reason', header: 'Why', cell: (hold) => hold.reasonLabel },
  {
    id: 'at',
    header: state === 'open' ? 'Waiting since' : 'Decided',
    numeric: true,
    cell: (hold) =>
      formatTime(
        state === 'open' ? hold.openedAt : (hold.decidedAt ?? hold.openedAt)
      ),
  },
  {
    id: 'state',
    header: 'State',
    cell: (hold) => {
      const pill = HOLD_STATE_PILLS[hold.state]
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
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
  const rows = holds.data?.holds ?? []
  const { caption, empty } = wordsFor(state, reason !== 'any')
  const tableId = useId()

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        state={filters}
        label="Filter holds"
        selects={[
          { key: 'state', label: 'State', options: STATES },
          { key: 'reason', label: 'Reason', options: REASONS },
        ]}
      />
      <Card padding="none" className="overflow-hidden">
        {/* A load that failed with holds on screen keeps them */}
        {holds.isError && holds.data && (
          <p className="px-4 pt-4 text-body-sm text-fg-muted">
            The holds could not be loaded again. These are the ones loaded
            before.
          </p>
        )}
        <DataTable
          id={tableId}
          columns={columnsFor(state)}
          rows={rows}
          rowKey={(hold) => hold.id}
          rowHref={(hold) => `/ops/holds/${hold.id}`}
          linkAs={RowLink}
          caption={caption}
          loading={holds.isPending}
          error={
            showsLoadError(holds)
              ? {
                  title: 'The holds did not load',
                  description: errorMessage(
                    holds.error,
                    'Try again in a moment.'
                  ),
                  onRetry: () => void holds.refetch(),
                }
              : null
          }
          empty={{
            ...empty,
            action: filters.filtered ? (
              <Button variant="outline" onClick={() => filters.reset()}>
                Clear filters
              </Button>
            ) : undefined,
          }}
        />
        <CursorPager
          state={filters}
          nextCursor={holds.data?.nextCursor}
          loading={holds.isPending || holds.isPlaceholderData}
          focusTarget={tableId}
          label="Pages of holds"
          className="border-t border-border p-4"
        />
      </Card>
    </div>
  )
}
