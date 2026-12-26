import { takeAlert } from '~server/alerts/ops'
import type { Tx } from '~server/db/client'
import { takeAlertContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const POST = defineRoute(takeAlertContract)(
  async ({ auth, body, db, now, params, permissions, requestId, session }) => ({
    status: 200,
    // A write route always runs in a transaction
    body: await takeAlert(db as Tx, {
      alertId: params.alertId,
      expectedVersion: body.expectedVersion,
      viewer: { id: session.user.id, permissions },
      auth,
      now,
      requestId,
    }),
  })
)
