import { Card, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { JournalsList } from '~components/ops/ledger/JournalsList'
import { LedgerHealthPanel } from '~components/ops/ledger/LedgerHealthPanel'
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
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Ledger
        </Typography>
        <Typography tone="muted">
          The journals are the final word on what money moved. Nothing here can
          be changed: a wrong journal is undone by another one.
        </Typography>
      </div>

      <section aria-labelledby="ledger-health" className="flex flex-col gap-4">
        <Typography variant="h3" as="h2" id="ledger-health">
          Does it balance
        </Typography>
        <LedgerHealthPanel />
      </section>

      <section
        aria-labelledby="ledger-journals"
        className="flex flex-col gap-4"
      >
        <Typography variant="h3" as="h2" id="ledger-journals">
          Journals
        </Typography>
        <Card padding="none" className="overflow-hidden">
          <JournalsList />
        </Card>
      </section>
    </div>
  )
}
