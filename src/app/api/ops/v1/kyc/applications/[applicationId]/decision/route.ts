import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { decideKycApplicationContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { decideApplication } from '~server/onboarding/review'
import { staffApplicationDetail } from '~server/onboarding/view'

export const POST = defineRoute(decideKycApplicationContract)(async ({
  auth,
  session,
  params,
  permissions,
  request,
  body,
  db,
  audit,
  auditNow,
  requestId,
  now,
}) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const decided = await decideApplication(tx, {
    applicationId: params.applicationId,
    decision:
      body.decision === 'approve'
        ? { decision: 'approve' }
        : { decision: 'reject', reason: body.reason },
    expectedVersion: body.expectedVersion,
    reviewerId: session.user.id,
    journey: journeyCallerOf(request),
    audit,
    auditNow,
    requestId,
    now,
  })
  // Nothing is appended to the outbox: an approval verifies the
  // customer in this transaction, so there is no background work to kick
  return {
    status: 200,
    body: await staffApplicationDetail(tx, {
      found: decided,
      auth,
      viewer: {
        id: session.user.id,
        permissions,
        journey: journeyCallerOf(request),
      },
    }),
  }
})
