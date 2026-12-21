import { requireCustomer } from '~server/customers'
import type { Tx } from '~server/db/client'
import { removeDestinationContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { destinationView, removeDestination } from '~server/transfers'
import { kickBackgroundWork } from '~server/work'

export const DELETE = defineRoute(removeDestinationContract)(async ({
  db,
  session,
  params,
  requestId,
  now,
}) => {
  const tx = db as Tx
  // Taking an address away only ever makes the account safer, so it is
  // open to any customer, whatever they may do otherwise
  const customer = await requireCustomer(tx, session)
  const destination = await removeDestination(tx, {
    customerId: customer.id,
    destinationId: params.destinationId,
    actor: { type: 'user', id: session.user.id },
    requestId,
    now,
  })
  // A send that waits to go there is stopped by the next run
  kickBackgroundWork()
  return {
    status: 200,
    body: { destination: destinationView(destination, now) },
  }
})
