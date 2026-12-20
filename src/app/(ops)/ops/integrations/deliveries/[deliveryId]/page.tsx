import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { WebhookDeliveryDetail } from '~components/ops/integrations/WebhookDeliveryDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Webhook delivery',
  path: '/ops/integrations',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function Page({
  params,
}: {
  params: Promise<{ deliveryId: string }>
}) {
  const { deliveryId } = await params
  if (!UUID.test(deliveryId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:integrations:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return <WebhookDeliveryDetail deliveryId={deliveryId} />
}
