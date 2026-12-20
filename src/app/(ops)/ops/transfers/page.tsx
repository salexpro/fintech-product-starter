import { Card, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { TransfersList } from '~components/ops/transfers/TransfersList'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Transfers',
  path: '/ops/transfers',
  noIndex: true,
})

export default async function TransfersPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading transfers is another
  if (!access.permissions.includes('ops:transfers:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canResolve = access.permissions.includes('ops:transfers:resolve')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Transfers
        </Typography>
        <Typography tone="muted">
          {canResolve
            ? 'Deposits and withdrawals. A parked one is a transfer background work could not finish: it waits, with its money where it was, until someone sends it on or ends it.'
            : 'Deposits and withdrawals, and the parked ones that wait for a person. Your role can read them and cannot resolve them.'}
        </Typography>
      </div>
      <Card padding="none" className="overflow-hidden">
        <TransfersList />
      </Card>
    </div>
  )
}
