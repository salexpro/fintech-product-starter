import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { InstrumentList } from '~components/trade/InstrumentList'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Trade',
  path: '/app/trade',
  noIndex: true,
})

export default function TradePage() {
  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Trade
        </Typography>
        <Typography tone="muted">
          Buy and sell shares with the dollars you hold. Pick one to see its
          price and place an order.
        </Typography>
      </div>
      <InstrumentList />
      <Button asChild variant="outline" className="self-start">
        <Link href="/app/orders">
          Your orders
          <ArrowRight aria-hidden />
        </Link>
      </Button>
    </div>
  )
}
