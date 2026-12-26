import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { resolveReconBreakContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { resolveBreakRequest } from '~server/reconciliation/ops-resolve'

export const POST = defineRoute(resolveReconBreakContract)(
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
    // A write route always runs in a transaction
    body: await resolveBreakRequest(db as Tx, {
      breakId: params.breakId,
      reason: body.reason,
      offsetLineId: body.offsetLineId,
      expectedVersion: body.expectedVersion,
      viewer: {
        id: session.user.id,
        permissions,
        journey: journeyCallerOf(request),
      },
      auth,
      now,
      requestId,
    }),
  })
)
