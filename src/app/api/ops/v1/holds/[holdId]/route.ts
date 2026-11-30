import { findHoldFor, holdOr404, holdView } from '~server/compliance/ops'
import { getHoldContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getHoldContract)(async ({
  auth,
  db,
  params,
  permissions,
  session,
}) => {
  // A hold about the caller is a hold that does not exist, to them
  const hold = holdOr404(await findHoldFor(db, params.holdId, session.user.id))
  return {
    status: 200,
    body: await holdView(db, {
      hold,
      auth,
      viewer: { id: session.user.id, permissions },
    }),
  }
})
