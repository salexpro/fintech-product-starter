import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getOpsOverviewContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { opsOverview } from '~server/ops/overview'

export const GET = defineRoute(getOpsOverviewContract)(
  async ({ db, now, permissions, session }) => ({
    status: 200,
    // Every count at one moment. A read route gets the pool, so the
    // snapshot can open a transaction of its own.
    body: await readSnapshot(db as Db, (tx) =>
      opsOverview(tx, { viewerId: session.user.id, permissions, now })
    ),
  })
)
