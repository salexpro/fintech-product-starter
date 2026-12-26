import { API_ERROR_CODES } from '~lib/api/problem'
import { requireCustomer } from '~server/customers'
import type { Db } from '~server/db/client'
import { getTransferContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { isMovingByItself, transferDetail } from '~server/transfers'
import { kickBackgroundWork } from '~server/work'

export const GET = defineRoute(getTransferContract)(async ({
  db,
  session,
  params,
}) => {
  const customer = await requireCustomer(db, session)
  // A read route gets the pool, so the detail can take a snapshot of
  // its own: the state and the timeline then always agree
  const detail = await transferDetail(db as Db, customer.id, params.transferId)
  if (!detail) {
    // The same answer for a transfer of someone else as for none
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no transfer with this id.',
    })
  }

  // A customer who is watching a transfer keeps it moving (ADR 0007), unless
  // nothing can move it before a certain time
  const { transfer, view, timeline, waitsUntil } = detail
  if (isMovingByItself(transfer) && !waitsUntil) kickBackgroundWork()
  return {
    status: 200,
    body: {
      transfer: view,
      timeline,
      waitsUntil: waitsUntil?.toISOString() ?? null,
    },
  }
})
