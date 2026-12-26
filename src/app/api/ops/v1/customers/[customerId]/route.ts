import { customerNotFound } from '~server/customers/ops-freeze'
import { readOpsCustomer } from '~server/customers/ops-read'
import { recordView } from '~server/customers/viewed'
import type { Db } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { getOpsCustomerContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getOpsCustomerContract)(async ({
  auth,
  db,
  now,
  params,
  permissions,
  request,
  requestId,
  session,
}) => {
  const viewer = {
    id: session.user.id,
    permissions,
    journey: journeyCallerOf(request),
  }
  // A read route gets the pool, not a transaction, so the read opens its
  // own snapshot. The person's own record is a record that does not exist
  const body = await readOpsCustomer(db as Db, {
    customerId: params.customerId,
    auth,
    viewer,
    now,
  })
  if (!body) throw customerNotFound()
  await recordView(db, {
    customerId: body.id,
    viewerId: viewer.id,
    requestId,
  })
  // Someone who watches what is under way keeps it moving, staff as well as
  // the customer (ADR 0007)
  if (Object.values(body.underWay).some((records) => records?.length)) {
    kickBackgroundWork()
  }
  return { status: 200, body }
})
