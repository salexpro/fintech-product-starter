import { APPLICATION_AGGREGATE } from '~domain/onboarding/application'
import type { Tx } from '~server/db/client'
import { decideKycApplicationContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { decideApplication } from '~server/onboarding/review'
import { staffApplicationView, staffTimeline } from '~server/onboarding/view'
import { timelineOf } from '~server/transitions'

export const POST = defineRoute(decideKycApplicationContract)(async ({
  session,
  params,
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
    audit,
    auditNow,
    requestId,
    now,
  })
  const transitions = await timelineOf(
    tx,
    APPLICATION_AGGREGATE,
    decided.application.id
  )
  return {
    status: 200,
    body: {
      application: staffApplicationView(decided),
      timeline: staffTimeline(transitions),
    },
  }
})
