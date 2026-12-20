import { Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { HoldsQueue } from '~components/ops/holds/HoldsQueue'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Holds',
  path: '/ops/holds',
  noIndex: true,
})

export default async function HoldsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading holds is another
  if (!access.permissions.includes('ops:holds:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canDecide = access.permissions.includes('ops:holds:decide')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Holds
        </Typography>
        <Typography tone="muted">
          {canDecide
            ? 'Movements of money that a check flagged. Each one waits until someone releases or rejects it, and the customer is told only that it is in review.'
            : 'Movements of money that a check flagged, and what was decided. Your role can read them and cannot decide them.'}
        </Typography>
      </div>
      <DemoQueueNote queue="holds" />
      <HoldsQueue />
    </div>
  )
}
