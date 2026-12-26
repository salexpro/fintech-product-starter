import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { revokeApiKeyContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { revokeApiKey } from '~server/integrations/ops'

export const POST = defineRoute(revokeApiKeyContract)(
  async ({
    auth,
    body,
    db,
    now,
    params,
    permissions,
    request,
    requestId,
    session,
  }) => ({
    status: 200,
    body: await revokeApiKey(db as Tx, {
      keyId: params.keyId,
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
    }),
  })
)
