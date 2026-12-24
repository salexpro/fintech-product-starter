import Link from 'next/link'
import { Suspense } from 'react'

import { Card, Skeleton, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { OpenAlerts } from '~components/ops/alerts/OpenAlerts'
import { PastAlerts } from '~components/ops/alerts/PastAlerts'
import { Watched } from '~components/ops/alerts/Watched'
import { TEXT_LINK } from '~components/ops/text-link'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Alerts',
  path: '/ops/alerts',
  noIndex: true,
})

export default async function AlertsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:alerts:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Alerts
        </Typography>
        <Typography tone="muted">
          The app looks for money that has stopped moving, even when nothing has
          failed. An alert ends when its problem is gone, and nobody can close
          one.
        </Typography>
        {demoMode() && (
          <Typography variant="body-sm" tone="muted">
            Nothing leaves the demo, and this page shows what would be sent. To
            see an alert begin, turn on the emergency stop in the{' '}
            <Link href="/ops/outbox" className={TEXT_LINK}>
              outbox
            </Link>{' '}
            as Morgan and wait a minute. The demo turns it off after ten.
          </Typography>
        )}
      </div>

      <section aria-labelledby="alerts-open" className="flex flex-col gap-4">
        <Typography variant="h3" as="h2" id="alerts-open">
          Wrong now
        </Typography>
        <OpenAlerts />
      </section>

      <section aria-labelledby="alerts-watched" className="flex flex-col gap-4">
        <Typography variant="h3" as="h2" id="alerts-watched">
          What is watched
        </Typography>
        <Watched isDemo={demoMode()} />
      </section>

      <section aria-labelledby="alerts-past" className="flex flex-col gap-4">
        <Typography variant="h3" as="h2" id="alerts-past">
          Over
        </Typography>
        <Card padding="none" className="overflow-hidden">
          {/* The page of the list is in the URL */}
          <Suspense fallback={<Skeleton className="m-4 h-40" />}>
            <PastAlerts />
          </Suspense>
        </Card>
      </section>
    </div>
  )
}
