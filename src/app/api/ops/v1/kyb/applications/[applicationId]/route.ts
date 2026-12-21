import { businessApplicationFor } from '~server/business/review'
import { kybApplicationDetail } from '~server/business/view'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getKybApplicationContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getKybApplicationContract)(
  async ({ auth, params, permissions, request, db, session }) => ({
    status: 200,
    // The application, its people and its moves at one moment
    body: await readSnapshot(db as Db, async (tx) =>
      kybApplicationDetail(tx, {
        found: await businessApplicationFor(
          tx,
          params.applicationId,
          session.user.id
        ),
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
