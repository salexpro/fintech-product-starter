import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getOutboxSummaryContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { outboxSummary } from '~server/outbox/ops-events'

export const GET = defineRoute(getOutboxSummaryContract)(async ({
  auth,
  db,
  permissions,
  session,
}) => {
  // The counts and the switches at one moment. A read route gets the
  // pool, so the snapshot can open a transaction of its own.
  const body = await readSnapshot(db as Db, (tx) =>
    outboxSummary(tx, { viewer: { id: session.user.id, permissions }, auth })
  )
  return { status: 200, body }
})
