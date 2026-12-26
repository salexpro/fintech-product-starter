import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import {
  createApiKeyContract,
  listApiKeysContract,
} from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import {
  createApiKey,
  isApiKeyClosed,
  listApiKeys,
} from '~server/integrations/ops'
import { OPS_PAGE_SIZE } from '~server/orders/ops-shared'

export const GET = defineRoute(listApiKeysContract)(
  async ({ auth, db, now, permissions, query, request, session }) => ({
    status: 200,
    body: await listApiKeys(db, {
      cursor: query.cursor,
      limit: query.limit ?? OPS_PAGE_SIZE,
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

export const POST = defineRoute(createApiKeyContract, {
  isResourceClosed: isApiKeyClosed,
})(async ({
  auth,
  body,
  db,
  now,
  permissions,
  request,
  requestId,
  session,
}) => {
  // A write route always runs in a transaction
  const { key, secret } = await createApiKey(db as Tx, {
    ...body,
    idempotencyKey: request.headers.get(IDEMPOTENCY_KEY_HEADER),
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
  return {
    status: 201,
    // The secret goes in this answer only, never in the stored one
    body: { key, secret: null },
    once: { secret },
    resource: { type: 'api_key', id: key.id },
  }
})
