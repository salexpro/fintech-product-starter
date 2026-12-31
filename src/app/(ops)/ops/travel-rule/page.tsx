import { GET as readList } from '~app/api/ops/v1/travel-rule/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { TravelRuleQueue } from '~components/ops/travel-rule/TravelRuleQueue'
import { ListPage } from '~components/ops/ListPage'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Travel Rule',
  path: '/ops/travel-rule',
  noIndex: true,
})

export default async function TravelRulePage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:travel-rule:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canDecide = access.permissions.includes('ops:travel-rule:decide')

  return (
    <ListPage
      // What the list asks for without a filter, which is how it opens
      seeds={[
        asks(readList, '/api/ops/v1/travel-rule', {
          params: { query: { state: 'in_review' } },
        }),
      ]}
      title="Travel Rule"
      about={
        canDecide
          ? 'Sends to outside addresses, and who sends and receives them. One in review waits for your decision. Its customer reads only that it is processing.'
          : 'Sends to outside addresses, and who sends and receives them. Your role can read the records and cannot decide them.'
      }
      note={<DemoQueueNote queue="travelRule" />}
    >
      <TravelRuleQueue />
    </ListPage>
  )
}
