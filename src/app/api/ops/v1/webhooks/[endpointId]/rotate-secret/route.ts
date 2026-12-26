import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { rotateWebhookSecretContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { rotateWebhookSecret } from '~server/integrations/ops'

export const POST = defineRoute(rotateWebhookSecretContract)(async ({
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
  const { endpoint, secret } = await rotateWebhookSecret(db as Tx, {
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
  return { status: 200, body: { endpoint, secret: null }, once: { secret } }
})
