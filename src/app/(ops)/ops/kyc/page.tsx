import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { KycQueue } from '~components/ops/kyc/KycQueue'
import { ListPage } from '~components/ops/ListPage'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Identity reviews',
  path: '/ops/kyc',
  noIndex: true,
})

export default async function IdentityReviewsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading reviews is another
  if (!access.permissions.includes('ops:kyc:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canDecide = access.permissions.includes('ops:kyc:decide')

  return (
    <ListPage
      title="Identity reviews"
      about={
        canDecide
          ? 'People the provider could not decide about. They cannot move money until you approve them.'
          : 'People the provider could not decide about, and what was decided. Your role can read it and cannot decide.'
      }
      note={<DemoQueueNote queue="identity" />}
    >
      <KycQueue />
    </ListPage>
  )
}
