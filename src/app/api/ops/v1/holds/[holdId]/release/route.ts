import { decideHoldRequest } from '~server/compliance/ops'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { releaseHoldContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(releaseHoldContract)(async ({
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
  const { asked, body: answer } = await decideHoldRequest(db as Tx, {
    holdId: params.holdId,
    action: 'release',
    expectedVersion: body.expectedVersion,
    note: body.note,
    onlyAsk: body.onlyAsk,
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
  // The flow learns of it from the event, as soon as this commits
  kickBackgroundWork()
  return { status: 200, body: answer }
})
