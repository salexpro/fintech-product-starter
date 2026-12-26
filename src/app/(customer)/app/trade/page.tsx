import { HydrationBoundary } from '@tanstack/react-query'

import { LATEST } from '~components/activity/latest'
import { PageHeader } from '~components/app/PageHeader'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { InstrumentList } from '~components/trade/InstrumentList'
import { LatestOrders } from '~components/trade/LatestOrders'
import { FIRST_RANGE } from '~components/trade/share-chart'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { getRouteRuntime } from '~server/http/runtime'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { tradeState } from '~server/pages/trade'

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
  if (!customer) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Trade" />
        <NoCustomerAccount description="Trading belongs to customers." />
      </div>
    )
  }
  const state = await tradeState(getDb(), customer.id, {
    range: FIRST_RANGE,
    latest: LATEST,
    now: getRouteRuntime().now(),
  })
  return (
    <HydrationBoundary state={state}>
      <div className="flex flex-col gap-6">
        <PageHeader title="Trade" />
        <InstrumentList />
        <LatestOrders />
      </div>
    </HydrationBoundary>
  )
}
