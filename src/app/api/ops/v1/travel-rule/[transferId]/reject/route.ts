import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { rejectTravelRuleContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { decideTravelRuleRequest } from '~server/travel-rule/ops'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(rejectTravelRuleContract)(async ({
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
  const { body: answer } = await decideTravelRuleRequest(db as Tx, {
    transferId: params.transferId,
    decision: { action: 'reject', note: body.note },
    expectedVersion: body.expectedVersion,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    now,
    requestId,
  })
  // The next step runs in the handler of its event, after the commit
  kickBackgroundWork()
  return { status: 200, body: answer }
})
