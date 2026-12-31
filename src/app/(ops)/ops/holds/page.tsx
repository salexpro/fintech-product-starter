import { GET as readList } from '~app/api/ops/v1/holds/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { HoldsQueue } from '~components/ops/holds/HoldsQueue'
import { ListPage } from '~components/ops/ListPage'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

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
    <ListPage
      // What the list asks for without a filter, which is how it opens
      seeds={[
        asks(
          readList,
          '/api/ops/v1/holds',
          { params: { query: { state: 'open' } } },
          (data) => ({
            queryKey: [
              'listHolds',
              { state: 'open', reason: null, cursor: null },
            ],
            data,
          })
        ),
      ]}
      title="Holds"
      about={
        canDecide
          ? 'Payments that a check stopped. Release or reject each one. Its customer is told only that it is in review.'
          : 'Payments that a check stopped, and what was decided. Your role can read them and cannot decide them.'
      }
      note={<DemoQueueNote queue="holds" />}
    >
      <HoldsQueue />
    </ListPage>
  )
}
