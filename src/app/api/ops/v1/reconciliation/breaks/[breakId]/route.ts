import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getReconBreakContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { breakOr404, breakView } from '~server/reconciliation/ops-read'

export const GET = defineRoute(getReconBreakContract)(
  async ({ auth, db, params, permissions, request, session }) => ({
    status: 200,
    body: await readSnapshot(db as Db, async (tx) =>
      breakView(tx, {
        row: await breakOr404(tx, params.breakId, session.user.id),
        auth,
        viewer: {
          id: session.user.id,
          permissions,
          journey: journeyCallerOf(request),
        },
      })
    ),
  })
)
