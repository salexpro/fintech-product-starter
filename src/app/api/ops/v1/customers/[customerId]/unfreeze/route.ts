import { unfreezeRequest } from '~server/customers/ops-freeze'
import { customerSummary } from '~server/customers/ops-read'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { unfreezeCustomerContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const POST = defineRoute(unfreezeCustomerContract)(async ({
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
  const { customer, approval } = await unfreezeRequest(tx, {
    customerId: params.customerId,
    expectedVersion: body.expectedVersion,
    reason: body.reason,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    now,
    requestId,
  })
  // Filed for a second person: nothing about the account has changed
  return {
    status: 202,
    body: {
      customer: await customerSummary(tx, auth, customer),
      approvalId: approval.id,
    },
  }
})
