import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { KybQueue } from '~components/ops/kyb/KybQueue'
import { ListPage } from '~components/ops/ListPage'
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
    <ListPage
      title="Business reviews"
      about={
        canDecide
          ? 'Every business comes here once its checks have reported. It cannot move money until you approve it.'
          : 'Every business, what the checks found and what was decided. Your role can read it and cannot decide.'
      }
      note={<DemoQueueNote queue="business" />}
    >
      <KybQueue />
    </ListPage>
  )
}
