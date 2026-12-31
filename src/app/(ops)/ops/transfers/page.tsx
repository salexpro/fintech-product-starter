import { GET as readList } from '~app/api/ops/v1/transfers/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { ListPage } from '~components/ops/ListPage'
import { TransfersList } from '~components/ops/transfers/TransfersList'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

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
    <ListPage
      // What the list asks for without a filter, which is how it opens
      seeds={[
        asks(readList, '/api/ops/v1/transfers', {
          params: { query: { state: 'parked' } },
        }),
      ]}
      title="Transfers"
      about={
        canResolve
          ? 'Deposits and withdrawals. A parked one is where background work gave up: its money stays put until somebody sends it on or ends it.'
          : 'Deposits and withdrawals. A parked one waits for an ops admin. Your role can read them and cannot resolve them.'
      }
    >
      <TransfersList />
    </ListPage>
  )
}
