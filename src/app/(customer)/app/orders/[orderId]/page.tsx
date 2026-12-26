import { HydrationBoundary } from '@tanstack/react-query'
import { notFound } from 'next/navigation'
import { z } from 'zod'

import { PageHeader } from '~components/app/PageHeader'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { OrderDetail } from '~components/trade/OrderDetail'
import { formatMoney } from '~domain/money/format'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { orderDetail } from '~server/orders'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { answered, seededState } from '~server/pages/seed'

const BACK = { href: '/app/orders', label: 'Orders' }

export async function generateMetadata({
  params,
}: PageProps<'/app/orders/[orderId]'>) {
  const { orderId } = await params
  return getMeta({
    title: 'Order',
    path: `/app/orders/${orderId}`,
    noIndex: true,
  })
}

export default async function OrderPage({
  params,
}: PageProps<'/app/orders/[orderId]'>) {
  const { orderId } = await params
  if (!z.uuid().safeParse(orderId).success) notFound()

  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  // Decided here, before any customer API is called: staff and people
  // without the customer role have no order to show
  const customer = await getPageCustomer(access.session.user.id)

  if (!customer) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader back={BACK} title="Order" />
        <NoCustomerAccount description="Orders belong to customers." />
      </div>
    )
  }

  const detail = await orderDetail(getDb(), customer.id, orderId)
  // Without one, the view asks the API and says what it answers
  const state = await seededState([
    detail &&
      answered(
        '/api/v1/orders/{orderId}',
        { params: { path: { orderId } } },
        detail.view
      ),
  ])
  const order = detail?.order

  return (
    <HydrationBoundary state={state}>
      <div className="flex flex-col gap-6">
        <PageHeader
          back={BACK}
          // What was asked for: that never changes
          title={
            order
              ? `${order.side === 'buy' ? 'Buy' : 'Sell'} ${formatMoney(order.quantity, order.symbol)}`
              : 'Order'
          }
        />
        <OrderDetail orderId={orderId} />
      </div>
    </HydrationBoundary>
  )
}
