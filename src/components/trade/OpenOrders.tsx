'use client'

import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'

import { AmountDisplay, Card, CardTitle, StatusPill } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { FailedCard } from '~components/app/FailedCard'
import { When } from '~components/app/When'
import { SHARE_SCALE, type InstrumentSymbol } from '~domain/money/assets'
import { showsLoadError } from '~lib/api/polling'

import { orderPill } from './order-status'
import { Price } from './Price'
import { openOrdersQueryOptions } from './queries'
import type { ApiOrder } from './types'

function OpenOrderRow({ order }: { order: ApiOrder }) {
  return (
    <li>
      <Link
        href={`/app/orders/${order.id}`}
        className="flex min-h-15 items-center gap-4 border-t border-border px-4 py-2 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-6"
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-label text-fg">
            {order.side === 'buy' ? 'Buy' : 'Sell'}{' '}
            <AmountDisplay
              value={order.quantity}
              currency={order.symbol}
              minDecimals={0}
              maxDecimals={SHARE_SCALE}
            />
          </span>
          <span className="text-caption text-fg-muted">
            {order.limitPrice ? (
              <>
                At <Price value={order.limitPrice} /> or better
                {order.expiresAt && (
                  <>
                    , until <When at={order.expiresAt} />
                  </>
                )}
              </>
            ) : (
              'At the market price'
            )}
          </span>
        </span>
        <StatusPill {...orderPill(order.displayState)} />
        <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" />
      </Link>
    </li>
  )
}

/** The orders of one share that are still working. Nothing without one. */
export function OpenOrders({ symbol }: { symbol: InstrumentSymbol }) {
  const open = useQuery(openOrdersQueryOptions(symbol))
  if (showsLoadError(open))
    return <FailedCard title="Open orders" query={open} />
  if (!open.data || open.data.orders.length === 0) return null
  return (
    <Card padding="none" className="overflow-hidden">
      <CardTitle as="h2" className="px-4 py-4 sm:px-6">
        Open orders
      </CardTitle>
      <ul>
        {open.data.orders.map((order) => (
          <OpenOrderRow key={order.id} order={order} />
        ))}
      </ul>
    </Card>
  )
}
