import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { ApprovalsQueue } from '~components/ops/approvals/ApprovalsQueue'
import { ListPage } from '~components/ops/ListPage'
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
    <ListPage
      title="Approvals"
      about={
        canDecide
          ? 'What one person asked for and another has to approve. Nothing happens until then, and nobody approves their own.'
          : 'What one person asked for and another has to approve. Your role can read it and cannot decide it.'
      }
      note={<DemoQueueNote queue="approvals" />}
    >
      <ApprovalsQueue />
    </ListPage>
  )
}
