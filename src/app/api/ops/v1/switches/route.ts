import { listOutboxSwitchesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { listSwitches } from '~server/outbox/ops-switches'

export const GET = defineRoute(listOutboxSwitchesContract)(async ({
  auth,
  db,
  permissions,
  session,
}) => {
  const switches = await listSwitches(db, {
    viewer: { id: session.user.id, permissions },
    auth,
  })
  return { status: 200, body: { switches } }
})
