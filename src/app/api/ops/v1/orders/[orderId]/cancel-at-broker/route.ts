import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { cancelOrderAtBrokerContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { cancelOrderAtBrokerRequest } from '~server/orders/ops-cancel'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(cancelOrderAtBrokerContract)(async ({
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
  // A write route always runs in a transaction
  const order = await cancelOrderAtBrokerRequest(db as Tx, {
    orderId: params.orderId,
    expectedVersion: body.expectedVersion,
    note: body.note,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    now,
    requestId,
  })
  // Events of the order behind this one find it ended, and finish
  kickBackgroundWork()
  return { status: 200, body: order }
})
