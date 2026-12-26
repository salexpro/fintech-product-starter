'use client'

import { useInfiniteQuery } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { useRef, useState } from 'react'

import {
  Button,
  Card,
  ContentState,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useFocusAfter,
} from '@acme/ui'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { OrderRow } from './order-row'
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
                minHeight="13rem"
                loadingLabel="Loading your orders"
                loading={
                  <div className="flex flex-col gap-7 px-5 py-4 sm:px-6">
                    {Array.from({ length: 4 }, (_, index) => (
                      <Skeleton key={index} className="h-9 w-full" />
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
                  {rows.map((order) => (
                    <li
                      key={order.id}
                      className="border-t border-border first:border-t-0"
                    >
                      <OrderRow order={order} />
                    </li>
                  ))}
                </ul>
                {orders.hasNextPage && (
                  <div className="border-t border-border p-3">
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
