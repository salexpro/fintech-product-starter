'use client'

import { useQuery } from '@tanstack/react-query'

import { Card, CardTitle } from '@acme/ui'
import { latestOrdersQueryOptions } from '~components/activity/activity-queries'
import { AppLink as Link } from '~components/app/AppLink'
import { FailedCard } from '~components/app/FailedCard'
import { showsLoadError } from '~lib/api/polling'

import { OrderRow } from './order-row'

/** The latest orders under the list of shares. Nothing before the first. */
export function LatestOrders() {
  const latest = useQuery(latestOrdersQueryOptions)
  if (showsLoadError(latest)) {
    return <FailedCard title="Your orders" query={latest} />
  }
  if (!latest.data || latest.data.orders.length === 0) return null
  return (
    <Card padding="none" className="overflow-hidden">
      <div className="flex items-baseline justify-between px-4 py-4 sm:px-6">
        <CardTitle as="h2">Your orders</CardTitle>
        <Link
          href="/app/orders"
          // Three letters are a small target: the padding makes it 24 px
          className="-m-1 rounded-sm p-1 text-label text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          All orders
        </Link>
      </div>
      <ul>
        {latest.data.orders.map((order) => (
          <li key={order.id} className="border-t border-border">
            <OrderRow order={order} />
          </li>
        ))}
      </ul>
    </Card>
  )
}
