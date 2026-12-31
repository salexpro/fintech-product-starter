import { API_ERROR_CODES } from '~lib/api/problem'
import {
  decodeHoldCursor,
  HOLD_PAGE_SIZE,
  holdSummaryOf,
  listHolds,
} from '~server/compliance/ops'
import { listHoldsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { customerNames } from '~server/ops/people'

export const GET = defineRoute(listHoldsContract)(async ({
  auth,
  db,
  query,
  session,
}) => {
  const filter = query.state ?? 'open'
  const reason = query.reason ?? null
  const cursor = query.cursor
    ? decodeHoldCursor(query.cursor, filter, reason)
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

  const page = await listHolds(db, {
    filter,
    reason,
    cursor,
    limit: query.limit ?? HOLD_PAGE_SIZE,
    viewerId: session.user.id,
  })
  const nameOf = await customerNames(
    db,
    auth,
    page.holds.map(({ customerId }) => customerId)
  )
  return {
    status: 200,
    body: {
      holds: page.holds.map((hold) =>
        holdSummaryOf(hold, nameOf(hold.customerId))
      ),
      nextCursor: page.nextCursor,
    },
  }
})
