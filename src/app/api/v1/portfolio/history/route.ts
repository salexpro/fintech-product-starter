import { requireCustomer } from '~server/customers'
import type { Db } from '~server/db/client'
import { getPortfolioHistoryContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { withOrderProblems } from '~server/orders'
import { portfolioHistoryOf, portfolioHistoryView } from '~server/portfolio'

export const GET = defineRoute(getPortfolioHistoryContract)(async ({
  db,
  session,
  query,
  now,
}) => {
  const customer = await requireCustomer(db, session)
  const history = await withOrderProblems(() =>
    portfolioHistoryOf(db as Db, customer.id, query.range, now)
  )
  return { status: 200, body: portfolioHistoryView(history) }
})
