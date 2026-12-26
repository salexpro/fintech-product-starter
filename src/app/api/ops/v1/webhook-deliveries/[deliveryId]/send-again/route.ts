import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { sendWebhookAgainContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { sendWebhookAgain } from '~server/integrations/ops'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(sendWebhookAgainContract)(async ({
  auth,
  body,
  db,
  now,
  params,
  permissions,
  request,
  requestId,
  session,
}) => {
  const delivery = await sendWebhookAgain(db as Tx, {
    deliveryId: params.deliveryId,
    ...body,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    now,
    requestId,
    request,
  })
  // The try it queued runs as soon as this commits
  kickBackgroundWork()
  return { status: 200, body: delivery }
})
