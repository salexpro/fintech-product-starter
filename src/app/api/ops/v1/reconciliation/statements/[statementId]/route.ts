import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getReconStatementContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { statementView } from '~server/reconciliation/ops-read'

export const GET = defineRoute(getReconStatementContract)(
  async ({ db, now, params, session }) => ({
    status: 200,
    body: await readSnapshot(db as Db, (tx) =>
      statementView(tx, {
        statementId: params.statementId,
        viewerId: session.user.id,
        now,
      })
    ),
  })
)
