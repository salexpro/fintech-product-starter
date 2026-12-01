import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { InstrumentList } from '~components/trade/InstrumentList'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Trade',
  path: '/app/trade',
  noIndex: true,
})

export default async function TradePage() {
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  // Decided here, before any customer API is called: staff and people
  // without the customer role have no account to show
  const customer = await getPageCustomer(access.session.user.id)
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
      {customer ? (
        <>
          <InstrumentList />
          <Button asChild variant="outline" className="self-start">
            <Link href="/app/orders">
              Your orders
              <ArrowRight aria-hidden />
            </Link>
          </Button>
        </>
      ) : (
        <NoCustomerAccount description="Trading belongs to customers, so there is nothing to show here." />
      )}
    </div>
  )
}
