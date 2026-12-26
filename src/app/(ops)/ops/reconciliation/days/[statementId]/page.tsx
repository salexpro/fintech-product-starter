import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { DayDetail } from '~components/ops/reconciliation/DayDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Bank statement',
  path: '/ops/reconciliation',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function StatementPage({
  params,
}: {
  params: Promise<{ statementId: string }>
}) {
  const { statementId } = await params
  if (!UUID.test(statementId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:recon:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return <DayDetail statementId={statementId} />
}
