import { GET as readList } from '~app/api/ops/v1/kyc/applications/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { KycQueue } from '~components/ops/kyc/KycQueue'
import { ListPage } from '~components/ops/ListPage'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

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
      // What the list asks for without a filter, which is how it opens
      seeds={[
        asks(
          readList,
          '/api/ops/v1/kyc/applications',
          { params: { query: { state: 'in_review', limit: 25 } } },
          (data) => ({
            queryKey: [
              'listKycReviewQueue',
              { state: 'in_review', id: null, cursor: null },
            ],
            data,
          })
        ),
      ]}
      title="Identity reviews"
      about={
        canDecide
          ? 'People who need a reviewer. They cannot move money until you approve them.'
          : 'People who need a reviewer, and what was decided. Your role can read it and cannot decide.'
      }
      note={<DemoQueueNote queue="identity" />}
    >
      <KycQueue />
    </ListPage>
  )
}
