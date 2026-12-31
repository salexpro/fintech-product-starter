import { notFound } from 'next/navigation'

import { GET as readRecord } from '~app/api/ops/v1/audit/[auditId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { AuditEntryDetail } from '~components/ops/audit/AuditEntryDetail'
import { OpsData } from '~components/ops/OpsData'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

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
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/audit/{auditId}', {
          params: { path: { auditId } },
        }),
      ]}
    >
      <AuditEntryDetail auditId={auditId} />
    </OpsData>
  )
}
