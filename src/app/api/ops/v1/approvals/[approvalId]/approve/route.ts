import { approveRequest } from '~server/approvals/decide'
import { approvalView } from '~server/approvals/ops-read'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { approveApprovalContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(approveApprovalContract)(async ({
  auth,
  body,
  db,
  now,
  params,
  permissions,
  request,
  requestId,
  session,
}) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const { row, viewer } = await approveRequest(tx, {
    approvalId: params.approvalId,
    expectedVersion: body.expectedVersion,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    now,
    requestId,
  })
  // What was approved goes on from its event, as soon as this commits
  kickBackgroundWork()
  return {
    status: 200,
    body: await approvalView(tx, {
      row,
      auth,
      viewer,
      now,
      answers: 'write',
    }),
  }
})
