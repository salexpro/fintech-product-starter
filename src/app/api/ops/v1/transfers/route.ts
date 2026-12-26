import { opsListOrderOf } from '~domain/transfers/ops-list'
import { API_ERROR_CODES } from '~lib/api/problem'
import { listOpsTransfersContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { customerNames } from '~server/ops/people'
import {
  decodeOpsTransferCursor,
  listOpsTransfers,
  OPS_TRANSFER_PAGE_SIZE,
  opsTransferSummaryOf,
} from '~server/transfers/ops-read'

export const GET = defineRoute(listOpsTransfersContract)(async ({
  auth,
  db,
  query,
  session,
}) => {
  const order = opsListOrderOf(query.state)
  const cursor = query.cursor
    ? decodeOpsTransferCursor(query.cursor, order)
    : null
  if (query.cursor && !cursor) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [
        {
          path: 'cursor',
          message:
            'Not a cursor of this list. Start again from the first page.',
        },
      ],
    })
  }

  const page = await listOpsTransfers(db, {
    filters: {
      state: query.state,
      isStuck: query.view === 'stuck',
      kind: query.kind,
      customerId: query.customerId,
      search: query.search,
    },
    cursor,
    limit: query.limit ?? OPS_TRANSFER_PAGE_SIZE,
    viewerId: session.user.id,
  })
  const nameOf = await customerNames(
    db,
    auth,
    page.transfers.map(({ customerId }) => customerId)
  )
  return {
    status: 200,
    body: {
      transfers: page.transfers.map((transfer) =>
        opsTransferSummaryOf(transfer, nameOf(transfer.customerId))
      ),
      nextCursor: page.nextCursor,
    },
  }
})
