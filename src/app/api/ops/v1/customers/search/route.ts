import {
  CUSTOMER_SEARCH_INVALID,
  readCustomerSearch,
} from '~domain/customers/search'
import { API_ERROR_CODES } from '~lib/api/problem'
import {
  CUSTOMER_PAGE_SIZE,
  searchOpsCustomers,
} from '~server/customers/ops-read'
import { searchOpsCustomersContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const POST = defineRoute(searchOpsCustomersContract)(async ({
  auth,
  body,
  db,
  session,
}) => {
  const search = readCustomerSearch(body.search)
  if (!search) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [{ path: 'search', message: CUSTOMER_SEARCH_INVALID }],
    })
  }
  const found = await searchOpsCustomers(db, {
    search,
    status: body.status,
    limit: body.limit ?? CUSTOMER_PAGE_SIZE,
    viewerId: session.user.id,
    auth,
  })
  return { status: 200, body: found }
})
