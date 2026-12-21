import { Suspense } from 'react'

import { Card, Skeleton, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { ReconciliationView } from '~components/ops/reconciliation/ReconciliationView'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Reconciliation',
  path: '/ops/reconciliation',
  noIndex: true,
})

export default async function ReconciliationPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:recon:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Reconciliation
        </Typography>
        <Typography tone="muted">
          Our ledger against the statements of our bank, day by day. A break is
          a movement that only one side has, or that the two have for different
          amounts. Each break says what to do about it. Nothing here moves
          money.
        </Typography>
      </div>
      <DemoQueueNote queue="reconciliation" />
      <Card padding="none" className="overflow-hidden">
        {/* The lists read their filters from the URL */}
        <Suspense fallback={<Skeleton className="m-4 h-40" />}>
          <ReconciliationView />
        </Suspense>
      </Card>
    </div>
  )
}
