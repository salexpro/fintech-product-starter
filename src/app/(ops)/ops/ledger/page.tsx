import { Card, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { JournalsList } from '~components/ops/ledger/JournalsList'
import { LedgerHealthPanel } from '~components/ops/ledger/LedgerHealthPanel'
import { PageHeader } from '~components/ops/PageHeader'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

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
    <div className="flex flex-col gap-5">
      <PageHeader title="Ledger">
        What money moved, for good. A journal is never changed: a wrong one is
        undone by another.
      </PageHeader>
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
  )
}
