import { approvalView, findApproval } from '~server/approvals/ops-read'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getApprovalContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getApprovalContract)(
  async ({ auth, db, now, params, permissions, request, session }) => ({
    status: 200,
    body: await readSnapshot(db as Db, async (tx) =>
      approvalView(tx, {
        row: await findApproval(tx, params.approvalId, session.user.id),
        auth,
        viewer: {
          id: session.user.id,
          permissions,
          journey: journeyCallerOf(request),
        },
        now,
        answers: 'read',
      })
    ),
  })
)
