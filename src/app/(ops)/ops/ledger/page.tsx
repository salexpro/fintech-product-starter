import { Card, Typography } from '@acme/ui'
import { GET as readJournals } from '~app/api/ops/v1/ledger/journals/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { JournalsList } from '~components/ops/ledger/JournalsList'
import { LedgerHealthPanel } from '~components/ops/ledger/LedgerHealthPanel'
import { OpsData } from '~components/ops/OpsData'
import { PageHeader } from '~components/ops/PageHeader'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Ledger',
  path: '/ops/ledger',
  noIndex: true,
})

export default async function LedgerPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading the ledger is another
  if (!access.permissions.includes('ops:ledger:read')) {
    return <AreaNotice kind="no_permission" />
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Ledger">
        What money moved, for good. A journal is never changed: a wrong one is
        undone by another.
      </PageHeader>
      <OpsData
        // Not the check above the list: it reads every entry of the ledger, so
        // it does not run for somebody who only stops at a link to this page
        seeds={[
          asks(readJournals, '/api/ops/v1/ledger/journals', {
            params: { query: {} },
          }),
        ]}
      >
        <div className="flex flex-col gap-6">
          <LedgerHealthPanel />
          <section
            aria-labelledby="ledger-journals"
            className="mt-3 flex flex-col gap-3"
          >
            <Typography variant="h4" as="h2" id="ledger-journals">
              Journals
            </Typography>
            <Card padding="none" className="overflow-hidden">
              <JournalsList />
            </Card>
          </section>
        </div>
      </OpsData>
    </div>
  )
}
