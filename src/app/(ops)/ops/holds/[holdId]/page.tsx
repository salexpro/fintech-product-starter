import { notFound } from 'next/navigation'

import { GET as readRecord } from '~app/api/ops/v1/holds/[holdId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { HoldDetail } from '~components/ops/holds/HoldDetail'
import { OpsData } from '~components/ops/OpsData'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Hold',
  path: '/ops/holds',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function HoldPage({
  params,
}: {
  params: Promise<{ holdId: string }>
}) {
  const { holdId } = await params
  if (!UUID.test(holdId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:holds:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/holds/{holdId}', {
          params: { path: { holdId } },
        }),
      ]}
    >
      <HoldDetail holdId={holdId} />
    </OpsData>
  )
}
