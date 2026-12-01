import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { OrdersList } from '~components/trade/OrdersList'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Orders',
  path: '/app/orders',
  noIndex: true,
})

export default async function OrdersPage() {
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  // Decided here, before any customer API is called: staff and people
  // without the customer role have no account to show
  const customer = await getPageCustomer(access.session.user.id)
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
      {customer ? (
        <OrdersList />
      ) : (
        <NoCustomerAccount description="Orders belong to customers, so there is nothing to show here." />
      )}
    </div>
  )
}
