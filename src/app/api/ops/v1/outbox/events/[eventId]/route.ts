import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getOutboxEventContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { eventOr404, eventView, findEvent } from '~server/outbox/ops-events'

export const GET = defineRoute(getOutboxEventContract)(async ({
  auth,
  db,
  params,
  permissions,
  request,
  session,
}) => {
  // The event and its audit rows at one moment
  const body = await readSnapshot(db as Db, async (tx) =>
    eventView(tx, {
      event: eventOr404(await findEvent(tx, params.eventId, session.user.id)),
      viewer: {
        id: session.user.id,
        permissions,
        journey: journeyCallerOf(request),
      },
      auth,
    })
  )
  return { status: 200, body }
})
