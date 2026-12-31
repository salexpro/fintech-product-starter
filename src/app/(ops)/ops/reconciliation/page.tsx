import { GET as readList } from '~app/api/ops/v1/reconciliation/statements/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { ListPage } from '~components/ops/ListPage'
import { ReconciliationView } from '~components/ops/reconciliation/ReconciliationView'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Reconciliation',
  path: '/ops/reconciliation',
  noIndex: true,
})

export default async function ReconciliationPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:recon:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <ListPage
      // What the list asks for without a filter, which is how it opens
      seeds={[
        asks(readList, '/api/ops/v1/reconciliation/statements', {
          params: { query: {} },
        }),
      ]}
      title="Reconciliation"
      about="Our ledger against the statements of the bank. A break is a movement that only one side has, or that the two have for different amounts."
      note={<DemoQueueNote queue="reconciliation" />}
    >
      <ReconciliationView />
    </ListPage>
  )
}
