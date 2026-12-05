import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getOpsTransferContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import {
  findOpsTransfer,
  opsTransferOr404,
  opsTransferView,
} from '~server/transfers/ops-read'
import { isMovingByItself } from '~server/transfers/read'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getOpsTransferContract)(async ({
  auth,
  db,
  params,
  permissions,
  request,
  session,
}) => {
  // The transfer, its customer, its moves, journals and events at one
  // moment, so the card never disagrees with its timeline. A read route
  // gets the pool, not a transaction, so the snapshot opens one.
  const { body, moving } = await readSnapshot(db as Db, async (tx) => {
    // A transfer of the caller is a transfer that does not exist, to them
    const transfer = opsTransferOr404(
      await findOpsTransfer(tx, params.transferId, session.user.id)
    )
    return {
      body: await opsTransferView(tx, {
        transfer,
        auth,
        viewer: {
          id: session.user.id,
          permissions,
          journey: journeyCallerOf(request),
        },
      }),
      moving: isMovingByItself(transfer),
    }
  })
  // Someone watching a transfer keeps it moving, staff as well as the
  // customer (ADR 0007): the page asks again while it moves
  if (moving) kickBackgroundWork()
  return { status: 200, body }
})
