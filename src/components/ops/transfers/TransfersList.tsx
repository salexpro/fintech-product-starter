'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { z } from 'zod'

import {
  Button,
  IconButton,
  shortenId,
  ShortId,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type DataTableColumn,
} from '@acme/ui'
import { Toolbar } from '~components/ops/Toolbar'
import { opsListOrderOf, type OpsListOrder } from '~domain/transfers/ops-list'
import { TRANSFER_STATES, type TransferState } from '~domain/transfers/states'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { CustomerName, RowLink, Waited } from '~components/ops/list-parts'
import {
  defineUrlState,
  useUrlState,
  type UrlState,
  type UrlValues,
} from '~lib/url-state'

import {
  KIND_LABELS,
  TRANSFER_STATE_PILLS,
  transferListQueryOptions,
  type OpsTransferSummary,
  type TransferListQuery,
} from './transfers-query'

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

type Column = DataTableColumn<OpsTransferSummary>

/**
 * The columns of a view. The parked queue says how long each has waited and
 * not that it is parked, which all of them are. How the money moves is not a
 * column either: dollars go by bank, and ACUSD on chain.
 */
function columnsOf(view: View): Column[] {
  const amount: Column = {
    id: 'amount',
    header: 'Amount',
    width: '9rem',
    unit: 'ACUSD',
    amount: (transfer) => ({
      value: transfer.amount,
      ...amountDisplayOf(transfer.asset),
    }),
  }
  const reasonOf = (transfer: OpsTransferSummary) =>
    transfer.reasonLabel ?? transfer.reason
  const state: Column = {
    id: 'state',
    header: 'State',
    grow: true,
    onSmall: 'aside',
    cell: (transfer) => {
      const reason = reasonOf(transfer)
      return (
        <>
          {/* Nothing that is stuck is where it should be, settled or not */}
          <StatusPill
            quiet={view !== 'stuck'}
            {...TRANSFER_STATE_PILLS[transfer.state]}
          />
          {reason && (
            <span
              title={reason}
              className="ml-2 hidden text-fg-muted sm:inline"
            >
              {reason}
            </span>
          )}
        </>
      )
    },
  }
  const kind: Column = {
    id: 'kind',
    header: 'Kind',
    width: '6.5rem',
    onSmall: 'line',
    cell: (transfer) => KIND_LABELS[transfer.kind],
  }
  const customer: Column = {
    id: 'customer',
    header: 'Customer',
    width: '9rem',
    onSmall: 'line',
    cell: ({ customerId, customerName }) => (
      <CustomerName id={customerId} name={customerName} />
    ),
  }
  // The parked queue has it in a column, and the others next to the state
  const reason: Column = {
    id: 'reason',
    header: 'Why',
    cell: reasonOf,
    ...(view === 'parked' ? { grow: true } : { smallOnly: true }),
  }
  const waiting: Column = {
    id: 'waiting',
    header: 'Waiting',
    numeric: true,
    width: '7rem',
    cell: ({ parkedAt, createdAt }) => <Waited since={parkedAt ?? createdAt} />,
  }
  const created: Column = {
    id: 'created',
    header: 'Created',
    numeric: true,
    width: '8.25rem',
    onSmall: 'line',
    cell: (transfer) => formatListTime(transfer.createdAt),
  }
  const reference: Column = {
    id: 'reference',
    header: 'Reference',
    width: '9.5rem',
    hideOnSmall: true,
    wideOnly: true,
    cell: ({ providerReference }) =>
      providerReference && (
        <ShortId value={providerReference} label="provider's reference" />
      ),
  }
  return view === 'parked'
    ? [amount, kind, customer, reason, waiting, reference]
    : [amount, kind, customer, state, reason, created, reference]
}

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
  const { view } = views.values
  const filters = filtersOf(view, useUrlState(transferFilters))
  const { customer } = filters.values

  return (
    <Tabs
      value={view}
      onValueChange={(value) => {
        if (isView(value)) views.set({ view: value })
      }}
    >
      <Toolbar
        tabs={
          <TabsList aria-label="Which transfers">
            {VIEWS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {VIEW_LABELS[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        }
        below={
          customer && (
            <p className="flex items-center gap-1 pl-1 text-body-sm text-fg-muted">
              <span>
                Only the transfers of customer{' '}
                <code className="text-fg" title={customer}>
                  {shortenId(customer)}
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
          )
        }
      >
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
            label: 'Transfer id or reference',
            hint: "A transfer id, or the provider's reference, in full.",
            invalidMessage:
              'Use the id or the reference as it is: letters, digits and the signs - _ : .',
          }}
        />
      </Toolbar>
      {VIEWS.map((value) => (
        <TabsContent key={value} value={value} className="mt-0">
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

/** The list and the pager of one view. */
function TransfersPanel({
  view,
  filters,
  onShowAll,
}: {
  view: View
  filters: UrlState<Shape>
  /** Moves to the full list, with the filters as they are. */
  onShowAll: () => void
}) {
  const listQuery = listQueryOf(view, filters.values, filters.cursor)
  const query = useQuery({
    ...transferListQueryOptions(listQuery),
    // The rows of the page before stay while the next one loads
    placeholderData: keepPreviousData,
  })
  // The order the server sorts in, so the caption says it
  const order = opsListOrderOf(listQuery.state)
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
    <RecordTable
      what="transfers"
      query={query}
      rows={query.data?.transfers}
      state={filters}
      columns={columnsOf(view)}
      rowKey={(transfer) => transfer.id}
      rowHref={(transfer) => `/ops/transfers/${transfer.id}`}
      linkAs={RowLink}
      caption={view === 'stuck' ? STUCK_CAPTION : CAPTIONS[order]}
      empty={empty}
    />
  )
}
