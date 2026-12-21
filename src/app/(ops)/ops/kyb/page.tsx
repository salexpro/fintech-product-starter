import { Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { KybQueue } from '~components/ops/kyb/KybQueue'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Business reviews',
  path: '/ops/kyb',
  noIndex: true,
})

export default async function BusinessReviewsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:kyb:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canDecide = access.permissions.includes('ops:kyb:decide')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Business reviews
        </Typography>
        <Typography tone="muted">
          {canDecide
            ? 'Every business application comes here once its checks have reported, clear or not. The business cannot move money until someone approves it.'
            : 'Every business application, what the checks found and what was decided. Your role can read them and cannot decide them.'}
        </Typography>
      </div>
      <DemoQueueNote queue="business" />
      <KybQueue />
    </div>
  )
}
