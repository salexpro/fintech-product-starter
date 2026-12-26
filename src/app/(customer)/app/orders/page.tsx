import Link from 'next/link'
import { ChartLine } from 'lucide-react'

import { Button } from '@acme/ui'
import { PageHeader } from '~components/app/PageHeader'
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
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Orders"
        actions={
          <Button asChild variant="outline">
            <Link href="/app/trade">
              <ChartLine aria-hidden />
              Trade
            </Link>
          </Button>
        }
      />
      {customer ? (
        <OrdersList />
      ) : (
        <NoCustomerAccount description="Orders belong to customers." />
      )}
    </div>
  )
}
