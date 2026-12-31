import { notFound } from 'next/navigation'

import { GET as readRecord } from '~app/api/ops/v1/reconciliation/breaks/[breakId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { OpsData } from '~components/ops/OpsData'
import { BreakDetail } from '~components/ops/reconciliation/BreakDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Break',
  path: '/ops/reconciliation',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function BreakPage({
  params,
}: {
  params: Promise<{ breakId: string }>
}) {
  const { breakId } = await params
  if (!UUID.test(breakId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:recon:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/reconciliation/breaks/{breakId}', {
          params: { path: { breakId } },
        }),
      ]}
    >
      <BreakDetail breakId={breakId} />
    </OpsData>
  )
}
