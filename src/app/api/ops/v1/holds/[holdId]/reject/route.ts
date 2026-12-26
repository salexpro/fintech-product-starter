import { decideHoldRequest } from '~server/compliance/ops'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { rejectHoldContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(rejectHoldContract)(async ({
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
  const { body: answer } = await decideHoldRequest(db as Tx, {
    holdId: params.holdId,
    action: 'reject',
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
  // The flow learns of it from the event, as soon as this commits
  kickBackgroundWork()
  return { status: 200, body: answer }
})
