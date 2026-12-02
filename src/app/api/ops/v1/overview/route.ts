import { getOpsOverviewContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { opsOverview } from '~server/ops/overview'

export const GET = defineRoute(getOpsOverviewContract)(
  async ({ db, now, permissions, session }) => ({
    status: 200,
    body: await opsOverview(db, {
      viewerId: session.user.id,
      permissions,
      now,
    }),
  })
)
