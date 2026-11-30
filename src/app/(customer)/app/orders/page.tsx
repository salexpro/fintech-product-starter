import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { OrdersList } from '~components/trade/OrdersList'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Orders',
  path: '/app/orders',
  noIndex: true,
})

export default function OrdersPage() {
  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Typography variant="h2" as="h1">
            Orders
          </Typography>
          <Typography tone="muted">
            Every order you placed, newest first.
          </Typography>
        </div>
        <Button asChild variant="outline">
          <Link href="/app/trade">
            Trade
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      </div>
      <OrdersList />
    </div>
  )
}
