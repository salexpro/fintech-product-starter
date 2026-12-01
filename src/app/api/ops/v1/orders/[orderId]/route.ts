import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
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
  session,
}) => {
  // The order, its fills, moves, journals and events at one moment, so
  // no part of the page disagrees with another. A read route gets the
  // pool, not a transaction, so the snapshot can open one of its own.
  const body = await readSnapshot(db as Db, async (tx) =>
    opsOrderView(tx, {
      order: recordOr404(await findOpsOrder(tx, params.orderId), 'order'),
      auth,
      viewer: { id: session.user.id, permissions },
      now,
    })
  )
  return { status: 200, body }
})
