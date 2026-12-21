import { Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { TravelRuleQueue } from '~components/ops/travel-rule/TravelRuleQueue'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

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
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Travel Rule
        </Typography>
        <Typography tone="muted">
          {canDecide
            ? 'Sends to outside addresses, and whether the details of who sends and who receives are settled. One in review waits for a decision, and its customer reads only that it is processing.'
            : 'Sends to outside addresses, and whether the details of who sends and who receives are settled. Your role can read them and cannot decide them.'}
        </Typography>
      </div>
      <DemoQueueNote queue="travelRule" />
      <TravelRuleQueue />
    </div>
  )
}
