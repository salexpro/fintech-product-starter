import { API_ERROR_CODES } from '~lib/api/problem'
import { requireCustomer } from '~server/customers'
import { listTransfersContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import {
  decodeTransferCursor,
  isMovingByItself,
  listTransfers,
  transferViews,
} from '~server/transfers'
import { kickBackgroundWork } from '~server/work'

export const GET = defineRoute(listTransfersContract)(async ({
  db,
  session,
  query,
}) => {
  const customer = await requireCustomer(db, session)

  const after =
    query.cursor === undefined ? null : decodeTransferCursor(query.cursor)
  if (query.cursor !== undefined && after === null) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [
        { path: 'cursor', message: 'This is not a cursor of this list.' },
      ],
    })
  }

  const page = await listTransfers(db, customer.id, {
    limit: query.limit,
    after,
  })
  // Someone is looking at transfers that are under way: keep them moving
  if (page.transfers.some(isMovingByItself)) kickBackgroundWork()
  return {
    status: 200,
    body: {
      transfers: await transferViews(db, page.transfers),
      nextCursor: page.nextCursor,
    },
  }
})
