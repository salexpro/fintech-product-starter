'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'

import {
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type DataTableColumn,
} from '@acme/ui'
import { INSTRUMENTS } from '~domain/money/assets'
import { ORDER_STATES } from '~domain/orders/order'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { CustomerName, RowLink } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/ListPage'
import { useUrlState, type UrlState } from '~lib/url-state'

import {
  customerOrdersHref,
  ORDER_STATE_LABELS,
  ORDER_STATE_PILLS,
  orderFilters,
  orderListQueryOptions,
  orderView,
  SIDE_LABELS,
  type OpsOrderSummary,
  type OrderView,
} from './orders-query'
import { STUCK_LABELS, trimDecimal } from './record-parts'

const VIEWS = {
  stuck: {
    label: 'Stuck',
    caption: 'Orders that background work gave up on, the oldest first',
    empty: {
      title: 'Nothing is stuck',
      description:
        'An order the broker has not ended within two days, or one behind a dead event, shows up here.',
    },
  },
  all: {
    label: 'All',
    caption: 'Every order, the newest first',
    empty: {
      title: 'No orders yet',
      description: 'Orders customers place show up here.',
    },
  },
} as const satisfies Record<OrderView, object>

const isView = (value: string): value is OrderView =>
  Object.hasOwn(VIEWS, value)

/** What an order is, in a few words: "Buy 2.5 NOVA". */
export const orderTitle = (order: {
  side: OpsOrderSummary['side']
  quantity: string
  symbol: string
}) =>
  `${SIDE_LABELS[order.side]} ${trimDecimal(order.quantity)} ${order.symbol}`

const nothingYet = (amount: string) => /^0(\.0*)?$/.test(amount)

const columns: DataTableColumn<OpsOrderSummary>[] = [
  { id: 'order', header: 'Order', width: '11rem', cell: orderTitle },
  {
    id: 'customer',
    header: 'Customer',
    width: '9rem',
    onSmall: 'line',
    cell: ({ customerId, customerName }) => (
      <CustomerName
        id={customerId}
        name={customerName}
        href={customerOrdersHref(customerId)}
      />
    ),
  },
  {
    id: 'state',
    header: 'State',
    grow: true,
    onSmall: 'aside',
    cell: ({ state, stuck }) => (
      <>
        <StatusPill
          status={ORDER_STATE_PILLS[state]}
          label={ORDER_STATE_LABELS[state]}
        />
        {stuck && (
          <span className="ml-2 hidden text-fg-muted sm:inline">
            {STUCK_LABELS[stuck]}
          </span>
        )}
      </>
    ),
  },
  {
    id: 'stuck',
    header: 'Why',
    smallOnly: true,
    cell: ({ stuck }) => stuck && STUCK_LABELS[stuck],
  },
  {
    // What has moved so far. Nothing has before the first fill
    id: 'filled',
    header: 'Filled for',
    width: '8rem',
    amount: ({ filledAmount }) =>
      nothingYet(filledAmount)
        ? null
        : { value: filledAmount, ...amountDisplayOf('USD') },
  },
  {
    id: 'placed',
    header: 'Placed',
    numeric: true,
    width: '8.5rem',
    onSmall: 'line',
    cell: (order) => formatListTime(order.createdAt),
  },
]

const STATE_OPTIONS = [
  { value: 'any', label: 'Any state' },
  ...ORDER_STATES.map((state) => ({
    value: state,
    label: ORDER_STATE_LABELS[state],
  })),
]

const SIDE_OPTIONS = [
  { value: 'any', label: 'Any side' },
  { value: 'buy', label: 'Buys' },
  { value: 'sell', label: 'Sells' },
]

const SYMBOL_OPTIONS = [
  { value: 'any', label: 'Any share' },
  ...Object.keys(INSTRUMENTS).map((symbol) => ({
    value: symbol,
    label: symbol,
  })),
]

/**
 * Every order, or the ones background work left for a person, a page at a
 * time. The view, the filters and the page are in the URL, so a list
 * can be shared as a link and Back steps through what was chosen. Each
 * row links to the order.
 */
export function OrdersList() {
  const tab = useUrlState(orderView)
  const filters = useUrlState(orderFilters)
  const { view } = tab.values

  return (
    <Tabs
      value={view}
      onValueChange={(value) => {
        if (isView(value)) tab.set({ view: value })
      }}
    >
      <Toolbar
        tabs={
          <TabsList aria-label="Which orders">
            {Object.entries(VIEWS).map(([value, { label }]) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        }
      >
        <FilterBar
          state={filters}
          label="Filter orders"
          selects={[
            { key: 'state', label: 'State', options: STATE_OPTIONS },
            { key: 'side', label: 'Side', options: SIDE_OPTIONS },
            { key: 'symbol', label: 'Share', options: SYMBOL_OPTIONS },
          ]}
          search={{
            key: 'id',
            label: 'Order or customer id',
            hint: 'The id in full, as the record shows it.',
            invalidMessage: 'That is not an id. Paste it in full.',
          }}
        />
      </Toolbar>
      {(Object.keys(VIEWS) as OrderView[]).map((value) => (
        <TabsContent key={value} value={value} className="mt-0">
          <OrdersPanel view={value} filters={filters} />
        </TabsContent>
      ))}
    </Tabs>
  )
}

function OrdersPanel({
  view,
  filters,
}: {
  view: OrderView
  filters: UrlState<(typeof orderFilters)['shape']>
}) {
  const query = useQuery({
    ...orderListQueryOptions(view, filters.values, filters.cursor),
    // The page before stays on screen while the next one loads
    placeholderData: keepPreviousData,
  })
  return (
    <RecordTable
      what="orders"
      query={query}
      rows={query.data?.orders}
      state={filters}
      columns={columns}
      rowKey={(order) => order.id}
      rowHref={(order) => `/ops/orders/${order.id}`}
      linkAs={RowLink}
      caption={VIEWS[view].caption}
      empty={
        filters.filtered
          ? {
              title: 'No orders match',
              description: 'Change the filters, or clear them.',
            }
          : VIEWS[view].empty
      }
    />
  )
}
