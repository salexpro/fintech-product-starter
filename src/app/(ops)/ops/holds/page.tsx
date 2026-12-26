import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { HoldsQueue } from '~components/ops/holds/HoldsQueue'
import { PageHeader } from '~components/ops/PageHeader'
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
    <div className="flex flex-col gap-5">
      <PageHeader title="Holds">
        {canDecide
          ? 'Payments that a check stopped. Release or reject each one. Its customer is told only that it is in review.'
          : 'Payments that a check stopped, and what was decided. Your role can read them and cannot decide them.'}
      </PageHeader>
      <HoldsQueue />
      <DemoQueueNote queue="holds" />
    </div>
  )
}
