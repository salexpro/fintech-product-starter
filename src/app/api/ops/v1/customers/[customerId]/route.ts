import { customerNotFound, readOpsCustomer } from '~server/customers/ops-read'
import { recordView } from '~server/customers/viewed'
import type { Db } from '~server/db/client'
import { getOpsCustomerContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getOpsCustomerContract)(async ({
  auth,
  db,
  now,
  params,
  permissions,
  requestId,
  session,
}) => {
  const viewer = {
    id: session.user.id,
    permissions,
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
  return { status: 200, body }
})
