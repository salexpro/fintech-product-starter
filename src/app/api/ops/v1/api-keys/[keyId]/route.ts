import { journeyCallerOf } from '~server/demo/journeys'
import { getApiKeyContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { getApiKey } from '~server/integrations/ops'

export const GET = defineRoute(getApiKeyContract)(
  async ({ auth, db, now, params, permissions, request, session }) => ({
    status: 200,
    body: await getApiKey(db, {
      keyId: params.keyId,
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
