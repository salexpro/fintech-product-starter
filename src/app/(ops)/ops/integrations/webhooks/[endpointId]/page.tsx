import { notFound } from 'next/navigation'

import { GET as readMore } from '~app/api/ops/v1/webhooks/[endpointId]/deliveries/route'
import { GET as readRecord } from '~app/api/ops/v1/webhooks/[endpointId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { WebhookEndpointDetail } from '~components/ops/integrations/WebhookEndpointDetail'
import { OpsData } from '~components/ops/OpsData'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Webhook endpoint',
  path: '/ops/integrations',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function Page({
  params,
}: {
  params: Promise<{ endpointId: string }>
}) {
  const { endpointId } = await params
  if (!UUID.test(endpointId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:integrations:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/webhooks/{endpointId}', {
          params: { path: { endpointId } },
        }),
        asks(readMore, '/api/ops/v1/webhooks/{endpointId}/deliveries', {
          params: { path: { endpointId }, query: {} },
        }),
      ]}
    >
      <WebhookEndpointDetail endpointId={endpointId} />
    </OpsData>
  )
}
