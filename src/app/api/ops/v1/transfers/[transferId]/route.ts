import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getOpsTransferContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import {
  findOpsTransfer,
  opsTransferOr404,
  opsTransferView,
} from '~server/transfers/ops-read'

export const GET = defineRoute(getOpsTransferContract)(async ({
  auth,
  db,
  params,
  permissions,
  session,
}) => {
  // The transfer, its customer, its moves, journals and events at one
  // moment, so the card never disagrees with its timeline. A read route
  // gets the pool, not a transaction, so the snapshot opens one.
  const body = await readSnapshot(db as Db, async (tx) => {
    // A transfer of the caller is a transfer that does not exist, to them
    const transfer = opsTransferOr404(
      await findOpsTransfer(tx, params.transferId, session.user.id)
    )
    return opsTransferView(tx, {
      transfer,
      auth,
      viewer: { id: session.user.id, permissions },
    })
  })
  return { status: 200, body }
})
