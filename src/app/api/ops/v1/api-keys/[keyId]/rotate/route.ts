import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { rotateApiKeyContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { rotateApiKey } from '~server/integrations/ops'

export const POST = defineRoute(rotateApiKeyContract)(async ({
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
  const { key, secret } = await rotateApiKey(db as Tx, {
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
  })
  return { status: 200, body: { key, secret: null }, once: { secret } }
})
