import { findHoldFor, holdOr404, holdView } from '~server/compliance/ops'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getHoldContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getHoldContract)(async ({
  auth,
  db,
  params,
  permissions,
  request,
  session,
}) => {
  // The hold, its customer and its moves at one moment, so the card
  // never disagrees with its timeline. A read route gets the pool, not
  // a transaction, so the snapshot can open one of its own.
  const body = await readSnapshot(db as Db, async (tx) => {
    // A hold about the caller is a hold that does not exist, to them
    const hold = holdOr404(
      await findHoldFor(tx, params.holdId, session.user.id)
    )
    return holdView(tx, {
      hold,
      auth,
      viewer: {
        id: session.user.id,
        permissions,
        journey: journeyCallerOf(request),
      },
      answers: 'read',
    })
  })
  return { status: 200, body }
})
