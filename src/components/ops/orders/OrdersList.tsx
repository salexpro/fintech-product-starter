'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useId } from 'react'

import {
  DataTable,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type DataTableColumn,
} from '@acme/ui'
import { INSTRUMENTS } from '~domain/money/assets'
import { ORDER_STATES } from '~domain/orders/order'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { useUrlState } from '~lib/url-state'

import {
  ORDER_STATE_LABELS,
  ORDER_STATE_PILLS,
  orderFilters,
  orderListQueryOptions,
  orderView,
  SIDE_LABELS,
  type OpsOrderSummary,
} from './orders-query'
import { formatTime, RowLink, STUCK_LABELS, trimDecimal } from './record-parts'

const VIEWS = {
  stuck: {
    label: 'Stuck',
    caption: 'Orders the sweeper left for a person, the oldest first',
    empty: {
      title: 'Nothing is stuck',
      description:
        'An order the broker has not ended two days after it was placed shows up here.',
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
} as const

type View = keyof typeof VIEWS

const isView = (value: string): value is View => Object.hasOwn(VIEWS, value)

/** What an order is, in a few words: "Buy 2.5 NOVA". */
export const orderTitle = (order: {
  side: OpsOrderSummary['side']
  quantity: string
  symbol: string
}) =>
  `${SIDE_LABELS[order.side]} ${trimDecimal(order.quantity)} ${order.symbol}`

const columnsFor = (view: View): DataTableColumn<OpsOrderSummary>[] => [
  { id: 'order', header: 'Order', cell: orderTitle },
  {
    id: 'state',
    header: 'State',
    cell: (order) => (
      <StatusPill
        status={ORDER_STATE_PILLS[order.state]}
        label={ORDER_STATE_LABELS[order.state]}
      />
    ),
  },
  {
    id: 'stuck',
    header: view === 'stuck' ? 'Why' : 'Stuck',
    cell: (order) => (order.stuck ? STUCK_LABELS[order.stuck] : 'No'),
  },
  {
    id: 'customer',
    header: 'Customer',
    hideOnSmall: true,
    cell: (order) => (
      <code className="text-body-sm">{order.customerId.slice(0, 8)}</code>
    ),
  },
  {
    id: 'placed',
    header: 'Placed',
    numeric: true,
    cell: (order) => formatTime(order.createdAt),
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
  { value: 'any', label: 'Buys and sells' },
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

const FIND_OPTIONS = [
  { value: 'order', label: 'Order id' },
  { value: 'customer', label: 'Customer id' },
]

/**
 * Every order, or the ones the sweeper left for a person, a page at a
 * time. The view, the filters and the page are in the URL, so a list
 * can be shared as a link and Back steps through what was chosen. Each
 * row links to the order.
 */
export function OrdersList() {
  const tab = useUrlState(orderView)
  const filters = useUrlState(orderFilters)
  const { view } = tab.values
  const orders = useQuery({
    ...orderListQueryOptions(view, filters.values, filters.cursor),
    // The page before stays on screen while the next one loads
    placeholderData: keepPreviousData,
  })
  const tableId = useId()
  const rows = orders.data?.orders ?? []
  const findLabel =
    filters.values.find === 'customer' ? 'Customer id' : 'Order id'

  return (
    <Tabs
      value={view}
      // Each view is a history entry, so a tab changes on a press, not
      // on focus: an arrow key moves focus and adds no entry
      activationMode="manual"
      onValueChange={(value) => {
        if (isView(value)) tab.set({ view: value })
      }}
    >
      <div className="flex flex-col gap-4 px-4 pt-4">
        <TabsList aria-label="Which orders">
          {Object.entries(VIEWS).map(([value, { label }]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <FilterBar
          state={filters}
          label="Filter orders"
          selects={[
            { key: 'state', label: 'State', options: STATE_OPTIONS },
            { key: 'side', label: 'Side', options: SIDE_OPTIONS },
            { key: 'symbol', label: 'Share', options: SYMBOL_OPTIONS },
            { key: 'find', label: 'Find by', options: FIND_OPTIONS },
          ]}
          search={{
            key: 'id',
            label: findLabel,
            hint: 'The id in full, as the record shows it.',
            invalidMessage: 'That is not an id. Paste it in full.',
          }}
        />
      </div>
      {Object.keys(VIEWS).map((value) => (
        <TabsContent key={value} value={value} className="mt-2">
          {value === view && (
            <>
              {/* A load that failed with orders on screen keeps them */}
              {orders.isError && orders.data && (
                <p className="px-4 pb-2 text-body-sm text-fg-muted">
                  The orders could not be loaded again. These are the ones
                  loaded before.
                </p>
              )}
              <DataTable
                id={tableId}
                columns={columnsFor(view)}
                rows={rows}
                rowKey={(order) => order.id}
                rowHref={(order) => `/ops/orders/${order.id}`}
                linkAs={RowLink}
                caption={VIEWS[view].caption}
                loading={orders.isPending}
                error={
                  showsLoadError(orders)
                    ? {
                        title: 'The orders did not load',
                        description: errorMessage(
                          orders.error,
                          'Try again in a moment.'
                        ),
                        onRetry: () => void orders.refetch(),
                      }
                    : null
                }
                empty={
                  filters.filtered
                    ? {
                        title: 'No orders match',
                        description: 'Change the filters, or clear them.',
                      }
                    : VIEWS[view].empty
                }
              />
            </>
          )}
        </TabsContent>
      ))}
      <CursorPager
        state={filters}
        nextCursor={orders.data?.nextCursor}
        loading={orders.isPending || orders.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of orders"
        className="border-t border-border p-4"
      />
    </Tabs>
  )
}
