import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { changeCustomerLevelContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { changeLevelRequest } from '~server/limits/level'

export const POST = defineRoute(changeCustomerLevelContract)(async ({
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
  const answer = await changeLevelRequest(db as Tx, {
    ...body,
    customerId: params.customerId,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    now,
    requestId,
  })
  return { status: answer.asked ? 202 : 200, body: answer.body }
})
