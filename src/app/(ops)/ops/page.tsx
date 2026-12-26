import { Typography } from '@acme/ui'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { OpsHome, TodaySoFar } from '~components/ops/home/OpsHome'
import { getMeta } from '~lib/metadata'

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
export default function OpsHomePage() {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <Typography variant="h2" as="h1">
          Overview
        </Typography>
        <TodaySoFar />
      </div>
      <OpsHome />
      <DemoQueueNote queue="home" />
    </div>
  )
}
