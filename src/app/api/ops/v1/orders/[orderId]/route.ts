import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getOpsOrderContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { findOpsOrder, opsOrderView } from '~server/orders/ops-read'
import { recordOr404 } from '~server/orders/ops-shared'

export const GET = defineRoute(getOpsOrderContract)(async ({
  auth,
  db,
  now,
  params,
  permissions,
  request,
  session,
}) => {
  // The order, its fills, moves, journals and events at one moment, so
  // no part of the page disagrees with another. An order on the
  // caller's own account is one that does not exist, to them. A read route gets the
  // pool, not a transaction, so the snapshot can open one of its own.
  const body = await readSnapshot(db as Db, async (tx) =>
    opsOrderView(tx, {
      order: recordOr404(
        await findOpsOrder(tx, params.orderId, session.user.id),
        'order'
      ),
      auth,
      viewer: {
        id: session.user.id,
        permissions,
        journey: journeyCallerOf(request),
      },
      now,
    })
  )
  return { status: 200, body }
})
