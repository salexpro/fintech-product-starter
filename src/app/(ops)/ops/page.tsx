import { HydrationBoundary } from '@tanstack/react-query'

import { Typography } from '@acme/ui'
import { GET as readMoney } from '~app/api/ops/v1/overview/money/route'
import { GET as readOverview } from '~app/api/ops/v1/overview/route'
import { InBrowser } from '~components/app/InBrowser'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { OpsHome, TodaySoFar } from '~components/ops/home/OpsHome'
import { getMeta } from '~lib/metadata'
import { asks } from '~server/pages/ask'
import { seededState } from '~server/pages/seed'

export const metadata = getMeta({
  title: 'Ops console',
  path: '/ops',
  noIndex: true,
})

/**
 * The home of the console. The layout has checked that the person may
 * open it, and each count and each figure is there only for the roles that
 * read its area: the API leaves the others out.
 */
export default async function OpsHomePage() {
  const state = await seededState([
    asks(readMoney, '/api/ops/v1/overview/money'),
    asks(readOverview, '/api/ops/v1/overview'),
  ])
  return (
    <HydrationBoundary state={state}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <Typography variant="h2" as="h1">
            Overview
          </Typography>
          <TodaySoFar />
        </div>
        <InBrowser>
          <OpsHome />
          <DemoQueueNote queue="home" />
        </InBrowser>
      </div>
    </HydrationBoundary>
  )
}
