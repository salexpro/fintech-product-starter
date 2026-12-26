import { requireCustomer } from '~server/customers'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getLimitsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { limitsOf } from '~server/limits/room'

export const GET = defineRoute(getLimitsContract)(async ({
  request,
  db,
  session,
  now,
}) => {
  const customer = await requireCustomer(db, session)
  // The transfers and the balances as of one moment
  const body = await readSnapshot(db as Db, (tx) =>
    limitsOf(tx, {
      customerId: customer.id,
      now,
      journey: journeyCallerOf(request),
    })
  )
  return { status: 200, body }
})
