import { listApprovals } from '~server/approvals/ops-read'
import { listApprovalsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(listApprovalsContract)(
  async ({ auth, db, query, session }) => ({
    status: 200,
    body: await listApprovals(db, {
      filter: query.state,
      cursor: query.cursor,
      limit: query.limit,
      viewerId: session.user.id,
      auth,
    }),
  })
)
