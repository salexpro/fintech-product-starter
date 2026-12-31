import { notFound } from 'next/navigation'

import { GET as readRecord } from '~app/api/ops/v1/travel-rule/[transferId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { OpsData } from '~components/ops/OpsData'
import { TravelRuleDetail } from '~components/ops/travel-rule/TravelRuleDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Travel Rule record',
  path: '/ops/travel-rule',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function TravelRuleRecordPage({
  params,
}: {
  params: Promise<{ transferId: string }>
}) {
  const { transferId } = await params
  if (!UUID.test(transferId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:travel-rule:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/travel-rule/{transferId}', {
          params: { path: { transferId } },
        }),
      ]}
    >
      <TravelRuleDetail transferId={transferId} />
    </OpsData>
  )
}
