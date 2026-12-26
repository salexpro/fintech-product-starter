import { API_ERROR_CODES } from '~lib/api/problem'
import {
  customerListName,
  CUSTOMER_PAGE_SIZE,
  listOpsCustomers,
} from '~server/customers/ops-read'
import { listOpsCustomersContract } from '~server/http/contracts'
import { decodeCursor } from '~server/http/cursor'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const GET = defineRoute(listOpsCustomersContract)(async ({
  auth,
  db,
  query,
  session,
}) => {
  const { status } = query
  const cursor = query.cursor
    ? decodeCursor(query.cursor, customerListName(status))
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
  const body = await listOpsCustomers(db, {
    status,
    cursor,
    limit: query.limit ?? CUSTOMER_PAGE_SIZE,
    viewerId: session.user.id,
    auth,
  })
  return { status: 200, body }
})
