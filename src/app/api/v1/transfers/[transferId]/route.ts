import { API_ERROR_CODES } from '~lib/api/problem'
import { requireCustomer } from '~server/customers'
import { getTransferContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import {
  isMovingByItself,
  transferOfCustomer,
  transferTimeline,
  transferViews,
} from '~server/transfers'
import { kickBackgroundWork } from '~server/work'

export const GET = defineRoute(getTransferContract)(async ({
  db,
  session,
  params,
}) => {
  const customer = await requireCustomer(db, session)
  const transfer = await transferOfCustomer(db, customer.id, params.transferId)
  if (!transfer) {
    // The same answer for a transfer of someone else as for none
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no transfer with this id.',
    })
  }

  // A customer who is watching a transfer keeps it moving (ADR 0007)
  if (isMovingByItself(transfer)) kickBackgroundWork()
  return {
    status: 200,
    body: {
      transfer: (await transferViews(db, [transfer]))[0],
      timeline: await transferTimeline(db, transfer),
    },
  }
})
