import { HydrationBoundary } from '@tanstack/react-query'
import { ChartLine } from 'lucide-react'

import { Button } from '@acme/ui'
import { GET as readOrders } from '~app/api/v1/orders/route'
import { AppLink as Link } from '~components/app/AppLink'
import { PageHeader } from '~components/app/PageHeader'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { OrdersList } from '~components/trade/OrdersList'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks, firstPage } from '~server/pages/ask'
import { getPageCustomer } from '~server/pages/customer'
import { seededState } from '~server/pages/seed'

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
  const state = await seededState([
    customer &&
      asks(
        readOrders,
        '/api/v1/orders',
        { params: { query: {} } },
        firstPage(['orders', 'list', 'all'])
      ),
  ])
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
        <HydrationBoundary state={state}>
          <OrdersList />
        </HydrationBoundary>
      ) : (
        <NoCustomerAccount description="Orders belong to customers." />
      )}
    </div>
  )
}
