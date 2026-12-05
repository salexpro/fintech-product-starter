import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { requeueOutboxEventContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { requeueEventRequest } from '~server/outbox/ops-events'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(requeueOutboxEventContract)(async ({
  auth,
  body,
  db,
  params,
  permissions,
  request,
  requestId,
  session,
}) => {
  // A write route always runs in a transaction
  const event = await requeueEventRequest(db as Tx, {
    eventId: params.eventId,
    expectedVersion: body.expectedVersion,
    note: body.note,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    requestId,
  })
  // The event is due now, and a run picks it up once this commits
  kickBackgroundWork()
  return { status: 200, body: event }
})
