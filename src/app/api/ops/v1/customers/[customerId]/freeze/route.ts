import { freezeRequest } from '~server/customers/ops-freeze'
import { customerSummary } from '~server/customers/ops-read'
import { underWayOf } from '~server/customers/under-way'
import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { freezeCustomerContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(freezeCustomerContract)(async ({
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
  const { customer, sessionsEnded } = await freezeRequest(tx, {
    customerId: params.customerId,
    expectedVersion: body.expectedVersion,
    reason: body.reason,
    viewer: {
      id: session.user.id,
      permissions,
      journey: journeyCallerOf(request),
    },
    auth,
    requestId,
  })
  // The customer is locked, so nothing is added to this meanwhile. The
  // ledger is not asked: an account can be frozen while it is down
  const summary = await customerSummary(tx, auth, customer)
  const underWay = await underWayOf(tx, {
    customer,
    customerName: summary.name,
    permissions,
    now,
  })
  // The broker is asked to cancel as soon as this commits
  kickBackgroundWork()
  return { status: 200, body: { customer: summary, sessionsEnded, underWay } }
})
