import { FUNDING_SOURCES } from '~domain/transfers/funding-sources'
import { requireCustomer } from '~server/customers'
import { listFundingSourcesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(listFundingSourcesContract)(async ({
  db,
  session,
}) => {
  await requireCustomer(db, session)
  // The demo links the same two made-up accounts to every customer
  return { status: 200, body: { fundingSources: [...FUNDING_SOURCES] } }
})
