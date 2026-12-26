import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { AuditEntryDetail } from '~components/ops/audit/AuditEntryDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Audit row',
  path: '/ops/audit',
  noIndex: true,
})

export default async function AuditEntryPage({
  params,
}: {
  params: Promise<{ auditId: string }>
}) {
  const { auditId } = await params
  if (!/^[1-9]\d{0,18}$/.test(auditId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:audit:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return <AuditEntryDetail auditId={auditId} />
}
