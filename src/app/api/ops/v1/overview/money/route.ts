import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getOpsMoneyContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { opsMoney } from '~server/ops/money'

export const GET = defineRoute(getOpsMoneyContract)(
  async ({ db, now, permissions, session }) => ({
    status: 200,
    // Every figure at one moment, as the counts next to them
    body: await readSnapshot(db as Db, (tx) =>
      opsMoney(tx, { viewerId: session.user.id, permissions, now })
    ),
  })
)
