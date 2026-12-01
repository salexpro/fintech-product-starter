import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { z } from 'zod'

import { Button, Typography } from '@acme/ui'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { OrderDetail } from '~components/trade/OrderDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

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

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Button asChild variant="link" className="self-start">
          <Link href="/app/orders">
            <ArrowLeft aria-hidden />
            All orders
          </Link>
        </Button>
        <Typography variant="h2" as="h1">
          Order
        </Typography>
      </div>
      {customer ? (
        <OrderDetail orderId={orderId} />
      ) : (
        <NoCustomerAccount description="Orders belong to customers, so there is nothing to show here." />
      )}
    </div>
  )
}
