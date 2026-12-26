import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getCustomerLimitsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { customerLimitsView } from '~server/limits/level'

export const GET = defineRoute(getCustomerLimitsContract)(
  async ({ auth, db, now, params, permissions, request, session }) => ({
    status: 200,
    body: await readSnapshot(db as Db, (tx) =>
      customerLimitsView(tx, {
        customerId: params.customerId,
        viewer: {
          id: session.user.id,
          permissions,
          journey: journeyCallerOf(request),
        },
        auth,
        now,
      })
    ),
  })
)
