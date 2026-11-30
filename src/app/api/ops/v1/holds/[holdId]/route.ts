import { findHold } from '~server/compliance/holds'
import { holdOr404, holdView } from '~server/compliance/ops'
import { getHoldContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getHoldContract)(async ({
  auth,
  db,
  params,
  permissions,
  session,
}) => {
  const hold = holdOr404(await findHold(db, params.holdId))
  return {
    status: 200,
    body: await holdView(db, {
      hold,
      auth,
      viewer: { id: session.user.id, permissions },
    }),
  }
})
