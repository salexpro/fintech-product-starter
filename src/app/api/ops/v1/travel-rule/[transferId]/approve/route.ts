import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { approveTravelRuleContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { decideTravelRuleRequest } from '~server/travel-rule/ops'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(approveTravelRuleContract)(async ({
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
  const { asked, body: answer } = await decideTravelRuleRequest(db as Tx, {
    transferId: params.transferId,
    decision: { action: 'approve', note: body.note },
    onlyAsk: body.onlyAsk,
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
  // Filed for a second person: nothing about the record has changed
  if (asked) return { status: 202, body: answer }
  // The next step runs in the handler of its event, after the commit
  kickBackgroundWork()
  return { status: 200, body: answer }
})
