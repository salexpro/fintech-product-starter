import { decideBusinessApplication } from '~server/business/review'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { decideKybApplicationContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const POST = defineRoute(decideKybApplicationContract)(async ({
  session,
  params,
  request,
  body: { expectedVersion, ...decision },
  db,
  audit,
  auditNow,
  requestId,
  now,
}) => {
  // Nothing is appended to the outbox: an approval verifies the
  // customer in this transaction, so there is no background work to kick
  const { id, state, version } = await decideBusinessApplication(db as Tx, {
    applicationId: params.applicationId,
    decision,
    expectedVersion,
    reviewerId: session.user.id,
    journey: journeyCallerOf(request),
    audit,
    auditNow,
    requestId,
    now,
  })
  return { status: 200, body: { id, state, version } }
})
