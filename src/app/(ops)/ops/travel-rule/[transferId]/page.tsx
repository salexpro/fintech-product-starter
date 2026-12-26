import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { TravelRuleDetail } from '~components/ops/travel-rule/TravelRuleDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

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
  return <TravelRuleDetail transferId={transferId} />
}
