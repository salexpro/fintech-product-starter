import { listAlerts } from '~server/alerts/ops'
import { listAlertsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(listAlertsContract)(
  async ({ auth, db, permissions, query, session }) => ({
    status: 200,
    body: await listAlerts(db, {
      ...query,
      viewer: { id: session.user.id, permissions },
      auth,
    }),
  })
)
