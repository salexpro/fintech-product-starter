import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { JournalDetail } from '~components/ops/ledger/JournalDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Journal',
  path: '/ops/ledger',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function JournalPage({
  params,
}: {
  params: Promise<{ journalId: string }>
}) {
  const { journalId } = await params
  if (!UUID.test(journalId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:ledger:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return <JournalDetail journalId={journalId.toLowerCase()} />
}
