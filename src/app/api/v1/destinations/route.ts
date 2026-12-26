import { requireCustomer } from '~server/customers'
import type { Tx } from '~server/db/client'
import { requireCapability } from '~server/eligibility'
import {
  addDestinationContract,
  listDestinationsContract,
} from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import {
  addDestination,
  coolOffHours,
  destinationView,
  listedDestinationView,
  listDestinations,
} from '~server/transfers'
import { counterpartiesOrNull } from '~server/travel-rule/vendor'

export const GET = defineRoute(listDestinationsContract)(async ({
  db,
  session,
  now,
}) => {
  const customer = await requireCustomer(db, session)
  const destinations = await listDestinations(db, customer.id)
  const providers = await counterpartiesOrNull()
  return {
    status: 200,
    body: {
      destinations: destinations.map((row) => listedDestinationView(row, now)),
      providers,
      coolOffHours: coolOffHours(),
    },
  }
})

export const POST = defineRoute(addDestinationContract)(async ({
  db,
  session,
  body,
  requestId,
  now,
}) => {
  // A write route always runs in a transaction. The step-up grant for
  // destination:add was checked in it before this handler ran.
  const tx = db as Tx
  // A place to send money to is for someone who may send money
  const customer = await requireCapability(tx, session, 'withdraw')
  const destination = await addDestination(tx, {
    customerId: customer.id,
    label: body.label,
    address: body.address,
    details: { providerId: null, recipientName: null, ...body.details },
    actor: { type: 'user', id: session.user.id },
    requestId,
    now,
  })
  return {
    status: 201,
    body: { destination: destinationView(destination, now) },
  }
})
