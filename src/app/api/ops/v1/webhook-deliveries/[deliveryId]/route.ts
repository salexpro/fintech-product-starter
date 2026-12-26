import { journeyCallerOf } from '~server/demo/journeys'
import { getWebhookDeliveryContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { getWebhookDelivery } from '~server/integrations/ops'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getWebhookDeliveryContract)(async ({
  auth,
  db,
  params,
  permissions,
  request,
  session,
}) => {
  const delivery = await getWebhookDelivery(db, {
    deliveryId: params.deliveryId,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
  })
  // A person watching a delivery keeps it moving (ADR 0007)
  if (delivery.state === 'waiting') kickBackgroundWork()
  return { status: 200, body: delivery }
})
