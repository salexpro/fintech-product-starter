import { Typography } from '@acme/ui'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { OpsHome } from '~components/ops/home/OpsHome'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Ops console',
  path: '/ops',
  noIndex: true,
})

/**
 * The home of the console. The layout has checked that the person may
 * open it, and each count is there only for the roles that read its
 * area: the API leaves the others out.
 */
export default function OpsHomePage() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          What waits for a person
        </Typography>
        <Typography tone="muted">
          The queues and the stuck work of each area your role can read, and
          whether background work runs.
        </Typography>
      </div>
      <DemoQueueNote queue="home" />
      <OpsHome />
    </div>
  )
}
