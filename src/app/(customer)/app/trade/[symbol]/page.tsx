import { HydrationBoundary } from '@tanstack/react-query'
import { notFound } from 'next/navigation'

import { AssetMark } from '@acme/ui'
import { GateNotice } from '~components/app/GateNotice'
import { PageHeader } from '~components/app/PageHeader'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { OpenOrders } from '~components/trade/OpenOrders'
import { OrderForm } from '~components/trade/OrderForm'
import { FIRST_RANGE, OPEN_ORDERS } from '~components/trade/share-chart'
import { ShareCard } from '~components/trade/ShareCard'
import { ShareHolding } from '~components/trade/ShareHolding'
import { isInstrumentSymbol } from '~domain/market/walk'
import { INSTRUMENTS } from '~domain/money/assets'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { capabilitiesOf } from '~server/eligibility'
import { getRouteRuntime } from '~server/http/runtime'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { shareState } from '~server/pages/share'
import { MOCK_ADAPTER } from '~server/providers/kinds'
import { marketDataProvider } from '~server/providers/marketData'

export async function generateMetadata({
  params,
}: PageProps<'/app/trade/[symbol]'>) {
  const { symbol } = await params
  return getMeta({
    title: isInstrumentSymbol(symbol) ? INSTRUMENTS[symbol].name : 'Trade',
    path: `/app/trade/${symbol}`,
    noIndex: true,
  })
}

export default async function SharePage({
  params,
}: PageProps<'/app/trade/[symbol]'>) {
  const { symbol } = await params
  if (!isInstrumentSymbol(symbol)) notFound()
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  // Decided here, before any customer API is called: staff and people
  // without the customer role have no account to show
  const customer = await getPageCustomer(access.session.user.id)
  const header = (
    <PageHeader
      back={{ href: '/app/trade', label: 'All shares' }}
      title={
        <span className="flex items-center gap-3">
          <AssetMark code={symbol} kind="equity" />
          <span className="flex flex-wrap items-baseline gap-x-2">
            {INSTRUMENTS[symbol].name}
            <span className="text-h4 font-medium text-fg-muted">{symbol}</span>
          </span>
        </span>
      }
    />
  )
  if (!customer) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <NoCustomerAccount description="Trading belongs to customers." />
      </div>
    )
  }
  const asked = capabilitiesOf(getDb(), access.session)
  const [state, may] = await Promise.all([
    shareState(getDb(), customer.id, {
      may: asked,
      symbol,
      range: FIRST_RANGE,
      openOrders: OPEN_ORDERS,
      now: getRouteRuntime().now(),
    }),
    asked,
  ])

  return (
    <HydrationBoundary state={state}>
      <div className="flex flex-col gap-6">
        {header}
        {/* The order form is beside the chart, and right after it on a phone */}
        <div className="grid grid-cols-1 items-start gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_22.5rem] lg:grid-rows-[auto_1fr]">
          <ShareCard
            symbol={symbol}
            isSimulated={marketDataProvider.selected() === MOCK_ADAPTER}
          />
          {/* The column has room for one choice of order type in a row */}
          <div className="flex min-w-0 flex-col gap-4 sm:gap-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:[&_[role=radiogroup]]:grid-cols-1">
            <GateNotice capability={may.trade} kind={customer.kind} narrow />
            <OrderForm symbol={symbol} />
          </div>
          <div className="flex min-w-0 flex-col gap-4 empty:hidden sm:gap-6">
            <ShareHolding symbol={symbol} />
            <OpenOrders symbol={symbol} />
          </div>
        </div>
      </div>
    </HydrationBoundary>
  )
}
