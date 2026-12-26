import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { resolveTransferContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { resolveTransferRequest } from '~server/transfers/ops-resolve'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(resolveTransferContract)(async ({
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
  const { asked, body: answer } = await resolveTransferRequest(db as Tx, {
    transferId: params.transferId,
    to: body.to,
    note: body.note,
    onlyAsk: body.onlyAsk,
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
  // Filed for a second person: nothing about the record has changed
  if (asked) return { status: 202, body: answer }
  // A transfer sent back to a hand-over has a new event, and one sent
  // back to its checks is due now: background work takes it from here
  kickBackgroundWork()
  return { status: 200, body: answer }
})
