import { Suspense } from 'react'

import { Card, Skeleton, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { ConversionsList } from '~components/ops/conversions/ConversionsList'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Conversions',
  path: '/ops/conversions',
  noIndex: true,
})

export default async function ConversionsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Conversions are read with the orders permission: one area
  if (!access.permissions.includes('ops:orders:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canPoll = access.permissions.includes('ops:orders:resolve')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Conversions
        </Typography>
        <Typography tone="muted">
          {canPoll
            ? 'Conversions between dollars and ACUSD. One the issuer has not ended after a day of polling is stuck, and once the cause is fixed you can have it polled again from its page.'
            : 'Conversions between dollars and ACUSD, and the ones that are stuck. Your role can read them and cannot act on them.'}
        </Typography>
      </div>
      <Card padding="none" className="overflow-hidden">
        {/* The list reads its filters from the URL */}
        <Suspense fallback={<Skeleton className="m-4 h-40" />}>
          <ConversionsList />
        </Suspense>
      </Card>
    </div>
  )
}
