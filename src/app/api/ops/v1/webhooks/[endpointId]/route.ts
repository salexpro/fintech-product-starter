import { journeyCallerOf } from '~server/demo/journeys'
import { getWebhookEndpointContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { getWebhookEndpoint } from '~server/integrations/ops'

export const GET = defineRoute(getWebhookEndpointContract)(
  async ({ auth, db, now, params, permissions, request, session }) => ({
    status: 200,
    body: await getWebhookEndpoint(db, {
      endpointId: params.endpointId,
      viewer: {
        id: session.user.id,
        permissions,
        journey: journeyCallerOf(request),
      },
      auth,
      now,
    }),
  })
)
