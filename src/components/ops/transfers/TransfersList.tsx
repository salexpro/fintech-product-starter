'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import Link from 'next/link'
import { useId } from 'react'
import { z } from 'zod'

import {
  AmountDisplay,
  Button,
  DataTable,
  IconButton,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { opsListOrderOf, type OpsListOrder } from '~domain/transfers/ops-list'
import { TRANSFER_STATES, type TransferState } from '~domain/transfers/states'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { amountDisplayOf, formatTime } from '~components/ops/holds/holds-query'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import {
  defineUrlState,
  useUrlState,
  type UrlState,
  type UrlValues,
} from '~lib/url-state'

import {
  KIND_LABELS,
  RAIL_LABELS,
  shortId,
  TRANSFER_STATE_PILLS,
  transferListQueryOptions,
  type OpsTransferSummary,
  type TransferListQuery,
} from './transfers-query'
import { Code } from '~components/ops/Code'

const VIEWS = ['parked', 'stuck', 'all'] as const
type View = (typeof VIEWS)[number]

const isView = (value: string): value is View =>
  (VIEWS as readonly string[]).includes(value)

const STATE_FILTERS = ['any', ...TRANSFER_STATES] as ['any', ...TransferState[]]

/**
 * Which view is shown, in the query string. The parked view is the
 * default, so the plain path is the queue that waits for a person. It
 * is kept apart from the filters, so Clear filters leaves the view as
 * it is.
 */
export const transferView = defineUrlState({
  view: z.enum(VIEWS).default('parked'),
})

/** The filters of the list, in the query string. */
export const transferFilters = defineUrlState({
  kind: z.enum(['any', 'deposit', 'withdrawal']).default('any'),
  state: z.enum(STATE_FILTERS).default('any'),
  customer: z.union([z.literal(''), z.uuid()]).default(''),
  search: z
    .string()
    .trim()
    .max(100)
    .regex(/^[A-Za-z0-9_:.-]*$/)
    .default(''),
})

type Shape = typeof transferFilters.shape
type Filters = UrlValues<Shape>

/** The query the API takes for the filters in the URL. */
export function listQueryOf(
  view: View,
  values: Filters,
  cursor: string | null
): TransferListQuery {
  // A chosen state narrows the full list alone
  const state =
    view === 'parked'
      ? 'parked'
      : view === 'all' && values.state !== 'any'
        ? values.state
        : undefined
  return {
    ...(view === 'stuck' ? { view } : {}),
    ...(state ? { state } : {}),
    ...(values.kind === 'any' ? {} : { kind: values.kind }),
    ...(values.customer ? { customerId: values.customer } : {}),
    ...(values.search ? { search: values.search } : {}),
    ...(cursor ? { cursor } : {}),
  }
}

const VIEW_LABELS = {
  parked: 'Parked',
  stuck: 'Stuck',
  all: 'All',
} as const satisfies Record<View, string>

/** What the table holds, in the order the server sorts it in. */
const CAPTIONS: Record<OpsListOrder, string> = {
  parked_first: 'Parked transfers, the one that has waited longest first',
  newest: 'Transfers, the newest first',
}
const STUCK_CAPTION =
  'Transfers that do not go on without a person, the newest first'

/** What a view says with nothing in it, and with nothing that matches. */
const EMPTY: Record<
  View,
  Record<'none' | 'noMatch', { title: string; description: string }>
> = {
  parked: {
    none: {
      title: 'Nothing is parked',
      description:
        'A transfer that background work could not finish waits here for a person.',
    },
    noMatch: {
      title: 'No parked transfer matches',
      description: 'Try other filters, or look for it among all transfers.',
    },
  },
  stuck: {
    none: {
      title: 'Nothing is stuck',
      description:
        'Here are the parked ones, those behind a dead event, and those with an answer that cannot be read.',
    },
    noMatch: {
      title: 'No stuck transfer matches',
      description: 'Try other filters, or look for it among all transfers.',
    },
  },
  all: {
    none: {
      title: 'No transfers yet',
      description: 'Deposits and withdrawals show up here.',
    },
    noMatch: {
      title: 'No transfers match',
      description: 'Try other filters, or clear them.',
    },
  },
}

const KIND_OPTIONS = [
  { value: 'any', label: 'Any kind' },
  { value: 'deposit', label: 'Deposits' },
  { value: 'withdrawal', label: 'Withdrawals' },
]

const STATE_OPTIONS = [
  { value: 'any', label: 'Any state' },
  ...TRANSFER_STATES.map((state) => ({
    value: state,
    label: TRANSFER_STATE_PILLS[state].label,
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

const columnsFor = (
  order: OpsListOrder
): DataTableColumn<OpsTransferSummary>[] => [
  {
    id: 'amount',
    header: 'Amount',
    cell: (transfer) => (
      <AmountDisplay
        value={transfer.amount}
        {...amountDisplayOf(transfer.asset)}
      />
    ),
  },
  {
    id: 'kind',
    header: 'Kind',
    // Two or three short words: cut in two they read as broken
    nowrap: true,
    cell: (transfer) =>
      `${KIND_LABELS[transfer.kind]}, ${RAIL_LABELS[transfer.rail].toLowerCase()}`,
  },
  {
    id: 'state',
    header: 'State',
    cell: (transfer) => {
      const pill = TRANSFER_STATE_PILLS[transfer.state]
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
  {
    id: 'reason',
    header: order === 'parked_first' ? 'Why' : 'Reason',
    cell: (transfer) => transfer.reasonLabel ?? transfer.reason ?? 'None',
  },
  {
    id: 'at',
    header: order === 'parked_first' ? 'Waiting since' : 'Created',
    numeric: true,
    cell: (transfer) =>
      formatTime(
        order === 'parked_first'
          ? (transfer.parkedAt ?? transfer.createdAt)
          : transfer.createdAt
      ),
  },
  {
    id: 'reference',
    header: 'Provider reference',
    hideOnSmall: true,
    cell: (transfer) =>
      transfer.providerReference ? (
        <Code>{transfer.providerReference}</Code>
      ) : (
        'None yet'
      ),
  },
]

/**
 * Every deposit and withdrawal, for staff. The parked ones come first,
 * in a view of their own, the one that has waited longest on top. Each
 * row links to the transfer, where it is resolved.
 *
 * The view, the filters and the page are in the query string, so a
 * list can be shared as a link and Back returns to the one before.
 */
export function TransfersList() {
  const views = useUrlState(transferView)
  const filters = useUrlState(transferFilters)
  const { view } = views.values

  return (
    <Tabs
      value={view}
      onValueChange={(value) => {
        if (isView(value)) views.set({ view: value })
      }}
    >
      <div className="px-4 pt-4">
        <TabsList aria-label="Which transfers">
          {VIEWS.map((value) => (
            <TabsTrigger key={value} value={value}>
              {VIEW_LABELS[value]}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {VIEWS.map((value) => (
        <TabsContent key={value} value={value} className="mt-2">
          <TransfersPanel
            view={value}
            filters={filters}
            onShowAll={() => views.set({ view: 'all' })}
          />
        </TabsContent>
      ))}
    </Tabs>
  )
}

/**
 * The filters as one view uses them. The other views are about states of
 * their own, so one chosen in the full list neither applies nor counts there.
 */
function filtersOf(view: View, filters: UrlState<Shape>): UrlState<Shape> {
  if (view === 'all') return filters
  const { kind, customer, search } = filters.values
  return { ...filters, filtered: kind !== 'any' || !!customer || !!search }
}

/** The filters, the list and the pager of one view. */
function TransfersPanel({
  view,
  filters: all,
  onShowAll,
}: {
  view: View
  filters: UrlState<Shape>
  /** Moves to the full list, with the filters as they are. */
  onShowAll: () => void
}) {
  const filters = filtersOf(view, all)
  const listQuery = listQueryOf(view, filters.values, filters.cursor)
  const query = useQuery({
    ...transferListQueryOptions(listQuery),
    // The rows of the page before stay while the next one loads
    placeholderData: keepPreviousData,
  })
  const tableId = useId()
  // The order the server sorts in, so the caption and columns say it
  const order = opsListOrderOf(listQuery.state)
  const rows = query.data?.transfers
  const empty = {
    ...EMPTY[view][filters.filtered ? 'noMatch' : 'none'],
    ...(filters.filtered &&
      view !== 'all' && {
        action: (
          <Button variant="outline" size="sm" onClick={onShowAll}>
            Look in all transfers
          </Button>
        ),
      }),
  }

  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-3 px-4 pt-2 pb-4">
        <FilterBar
          state={filters}
          label="Filter transfers"
          selects={[
            { key: 'kind', label: 'Kind', options: KIND_OPTIONS },
            ...(view === 'all'
              ? [
                  {
                    key: 'state' as const,
                    label: 'State',
                    options: STATE_OPTIONS,
                  },
                ]
              : []),
          ]}
          search={{
            key: 'search',
            label: 'Transfer or reference',
            hint: "A transfer id, or the provider's reference, in full.",
            invalidMessage:
              'Use the id or the reference as it is: letters, digits and the signs - _ : .',
          }}
        />
        {filters.values.customer && (
          <p className="flex flex-wrap items-center gap-2 text-body-sm text-fg-muted">
            <span>
              Only the transfers of customer{' '}
              <code className="text-fg">
                {shortId(filters.values.customer)}
              </code>
            </span>
            <IconButton
              aria-label="Show the transfers of every customer"
              variant="ghost"
              size="sm"
              onClick={() => filters.set({ customer: '' })}
            >
              <X />
            </IconButton>
          </p>
        )}
      </div>
      {/* A load that failed with rows on screen keeps them */}
      {query.isError && query.data && (
        <p className="px-4 pb-2 text-body-sm text-fg-muted">
          The transfers could not be loaded again. These are the ones loaded
          before.
        </p>
      )}
      <DataTable
        id={tableId}
        columns={columnsFor(order)}
        rows={rows}
        rowKey={(transfer) => transfer.id}
        rowHref={(transfer) => `/ops/transfers/${transfer.id}`}
        linkAs={RowLink}
        caption={view === 'stuck' ? STUCK_CAPTION : CAPTIONS[order]}
        loading={query.isPending}
        error={
          showsLoadError(query)
            ? {
                title: 'The transfers did not load',
                description: errorMessage(
                  query.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void query.refetch(),
              }
            : null
        }
        empty={empty}
      />
      <CursorPager
        state={filters}
        nextCursor={query.data?.nextCursor}
        loading={query.isPending || query.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of transfers"
        className="border-t border-border p-4 empty:hidden"
      />
    </div>
  )
}
