'use client'

import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronRight, ReceiptText } from 'lucide-react'
import Link from 'next/link'
import { useRef, useState } from 'react'

import {
  AmountDisplay,
  Button,
  Card,
  ContentState,
  Skeleton,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useFocusAfter,
} from '@acme/ui'
import { SHARE_SCALE } from '~domain/money/assets'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { orderTitle } from './OrderDetail'
import { orderPill } from './order-status'
import { ordersListQueryOptions } from './queries'
import type { ApiOrderGroup } from './types'

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'done', label: 'Filled' },
  { value: 'closed', label: 'Ended' },
] as const satisfies readonly { value: ApiOrderGroup | 'all'; label: string }[]

type Filter = (typeof FILTERS)[number]['value']

const EMPTY_COPY: Record<Filter, string> = {
  all: 'Orders you place show here.',
  open: 'No order is working right now.',
  done: 'No order has filled yet.',
  closed: 'No order has ended without filling.',
}

const when = (iso: string) =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso))

/**
 * The orders of the customer, newest first, in three groups: still
 * working, filled, and ended without filling. A page at a time.
 */
export function OrdersList() {
  const [filter, setFilter] = useState<Filter>('all')
  const orders = useInfiniteQuery(ordersListQueryOptions(filter))
  const rows = orders.data?.pages.flatMap((page) => page.orders) ?? []
  const list = useRef<HTMLUListElement>(null)
  const focusAfter = useFocusAfter()

  // On the last page Show more goes away: focus the first order it added
  const showMore = () => {
    const first = rows.length
    void orders.fetchNextPage().then((result) => {
      if (result.hasNextPage) return
      focusAfter(() => list.current?.querySelectorAll('a')[first] ?? null)
    })
  }

  return (
    <div className="flex flex-col">
      <Tabs
        value={filter}
        onValueChange={(value) => setFilter(value as Filter)}
      >
        <TabsList aria-label="Which orders">
          {FILTERS.map(({ value, label }) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {/* One panel per filter, so each tab points at its own. Only the
            active one renders the list. */}
        {FILTERS.map(({ value }) => (
          <TabsContent key={value} value={value}>
            <Card padding="none" className="overflow-hidden">
              <ContentState
                status={
                  orders.isPending
                    ? 'loading'
                    : showsLoadError(orders)
                      ? 'error'
                      : rows.length === 0
                        ? 'empty'
                        : 'ready'
                }
                minHeight="9rem"
                loadingLabel="Loading your orders"
                loading={
                  <div className="flex flex-col gap-3 p-6">
                    {Array.from({ length: 3 }, (_, index) => (
                      <Skeleton key={index} className="h-12 w-full" />
                    ))}
                  </div>
                }
                error={{
                  title: 'Your orders did not load',
                  description: errorMessage(
                    orders.error,
                    'Try again in a moment.'
                  ),
                  onRetry: () => void orders.refetch(),
                }}
                empty={{
                  icon: <ReceiptText />,
                  title: 'No orders',
                  description: EMPTY_COPY[filter],
                }}
              >
                <ul ref={list}>
                  {rows.map((order, index) => {
                    const pill = orderPill(order.displayState)
                    return (
                      <li
                        key={order.id}
                        className={
                          index > 0 ? 'border-t border-border' : undefined
                        }
                      >
                        <Link
                          href={`/app/orders/${order.id}`}
                          className="flex items-center gap-4 px-6 py-3 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="text-body-sm font-medium text-fg">
                              {orderTitle(order)}
                            </span>
                            <span className="text-caption text-fg-subtle">
                              {when(order.createdAt)}
                            </span>
                          </span>
                          <AmountDisplay
                            value={order.quantity}
                            currency={order.symbol}
                            minDecimals={0}
                            maxDecimals={SHARE_SCALE}
                            className="text-body-sm text-fg-muted"
                          />
                          <StatusPill status={pill.status} label={pill.label} />
                          <ChevronRight
                            aria-hidden
                            className="size-4 shrink-0 text-fg-subtle"
                          />
                        </Link>
                      </li>
                    )
                  })}
                </ul>
                {orders.hasNextPage && (
                  <div className="border-t border-border p-4">
                    <Button
                      variant="ghost"
                      fullWidth
                      loading={orders.isFetchingNextPage}
                      onClick={showMore}
                    >
                      Show more
                    </Button>
                  </div>
                )}
              </ContentState>
            </Card>
          </TabsContent>
        ))}
      </Tabs>
    </div>
  )
}
