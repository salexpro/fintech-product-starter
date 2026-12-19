import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { setWebhookEndpointStatusContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { setWebhookEndpointStatus } from '~server/integrations/ops'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(setWebhookEndpointStatusContract)(async ({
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
  const endpoint = await setWebhookEndpointStatus(db as Tx, {
    endpointId: params.endpointId,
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
  // A resumed endpoint has deliveries that waited for it
  if (endpoint.status === 'active') kickBackgroundWork()
  return { status: 200, body: endpoint }
})
