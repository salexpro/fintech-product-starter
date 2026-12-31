import { Suspense } from 'react'

import { Card, Typography } from '@acme/ui'
import { GET as readAlerts } from '~app/api/ops/v1/alerts/route'
import { GET as readWatch } from '~app/api/ops/v1/alerts/watch/route'
import { AppLink as Link } from '~components/app/AppLink'
import { AreaNotice } from '~components/app/AreaNotice'
import { OpenAlerts } from '~components/ops/alerts/OpenAlerts'
import { PastAlerts } from '~components/ops/alerts/PastAlerts'
import { Watched } from '~components/ops/alerts/Watched'
import { OpsData } from '~components/ops/OpsData'
import { PageHeader } from '~components/ops/PageHeader'
import { TEXT_LINK } from '~components/ops/text-link'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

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
      <PageHeader title="Alerts">
        The app looks for money that has stopped moving, also when nothing has
        failed. An alert ends when its problem is gone, and nobody can close
        one.
        {demoMode() && (
          <>
            {' '}
            Nothing leaves the demo. To see one begin, turn on the emergency
            stop in the{' '}
            <Link href="/ops/outbox" className={TEXT_LINK}>
              outbox
            </Link>{' '}
            as Morgan and wait a minute. The demo turns it off after ten.
          </>
        )}
      </PageHeader>

      <OpsData
        seeds={[
          asks(readAlerts, '/api/ops/v1/alerts'),
          asks(readWatch, '/api/ops/v1/alerts/watch'),
          asks(readAlerts, '/api/ops/v1/alerts', {
            params: { query: { view: 'past' } },
          }),
        ]}
      >
        <div className="flex flex-col gap-8">
          <section
            aria-labelledby="alerts-open"
            className="flex flex-col gap-3"
          >
            <Typography variant="h4" as="h2" id="alerts-open">
              Open alerts
            </Typography>
            <OpenAlerts />
          </section>

          <section
            aria-labelledby="alerts-watched"
            className="flex flex-col gap-3"
          >
            <Typography variant="h4" as="h2" id="alerts-watched">
              What is watched
            </Typography>
            <Watched isDemo={demoMode()} />
          </section>

          <section
            aria-labelledby="alerts-past"
            className="flex flex-col gap-3"
          >
            <Typography variant="h4" as="h2" id="alerts-past">
              Past alerts
            </Typography>
            <Card padding="none" className="overflow-hidden">
              {/* The page of the list is in the URL */}
              <Suspense>
                <PastAlerts />
              </Suspense>
            </Card>
          </section>
        </div>
      </OpsData>
    </div>
  )
}
