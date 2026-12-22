import { Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { ApprovalsQueue } from '~components/ops/approvals/ApprovalsQueue'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Approvals',
  path: '/ops/approvals',
  noIndex: true,
})

export default async function ApprovalsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:approvals:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canDecide = access.permissions.includes('ops:approvals:decide')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Approvals
        </Typography>
        <Typography tone="muted">
          {canDecide
            ? 'Actions one person asked for and another has to approve. Nothing happens until someone does, and nobody approves their own.'
            : 'Actions one person asked for and another has to approve. Your role can read them and cannot decide them.'}
        </Typography>
      </div>
      <DemoQueueNote queue="approvals" />
      <ApprovalsQueue />
    </div>
  )
}
