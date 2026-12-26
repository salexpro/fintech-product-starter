import { customerSummary } from '~server/customers/ops-read'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { removeSecondFactorContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { askToRemoveSecondFactor } from '~server/recovery/ops-second-factor'

export const POST = defineRoute(removeSecondFactorContract)(async ({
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
  const tx = db as Tx
  const { customer, approval } = await askToRemoveSecondFactor(tx, {
    customerId: params.customerId,
    ...body,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    now,
    requestId,
  })
  // Filed for a second person: nothing about the customer has changed
  return {
    status: 202,
    body: {
      customer: await customerSummary(tx, auth, customer),
      approvalId: approval.id,
    },
  }
})
