import { Suspense } from 'react'

import { Card, Skeleton, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { OrdersList } from '~components/ops/orders/OrdersList'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Orders',
  path: '/ops/orders',
  noIndex: true,
})

export default async function OrdersPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading orders is another
  if (!access.permissions.includes('ops:orders:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canEnd = access.permissions.includes('ops:orders:resolve')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Orders
        </Typography>
        <Typography tone="muted">
          {canEnd
            ? 'Share orders of every customer. An order the broker has not ended two days after it was placed is stuck, and you can end it at the broker from its page.'
            : 'Share orders of every customer, and the ones that are stuck. Your role can read them and cannot end them.'}
        </Typography>
      </div>
      <Card padding="none" className="overflow-hidden">
        {/* The list reads its filters from the URL */}
        <Suspense fallback={<Skeleton className="m-4 h-40" />}>
          <OrdersList />
        </Suspense>
      </Card>
    </div>
  )
}
