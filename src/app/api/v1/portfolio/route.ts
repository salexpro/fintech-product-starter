import { requireCustomer } from '~server/customers'
import type { Db } from '~server/db/client'
import { getPortfolioContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { portfolioOf, portfolioView } from '~server/portfolio'
import { kickBackgroundWork } from '~server/work'

export const GET = defineRoute(getPortfolioContract)(async ({
  db,
  session,
  now,
}) => {
  const customer = await requireCustomer(db, session)
  // A read route gets the pool, so the amounts and what changed in them
  // are read in one snapshot
  const portfolio = await portfolioOf(db as Db, customer.id, now)
  // A customer who is watching money that is on its way, or set aside
  // for a request, keeps it moving (ADR 0007). The home page asks again
  // while that lasts, and on a quiet deployment its asking is what
  // settles the deposit.
  if (
    portfolio.positions.some(
      ({ pending, due, locked }) =>
        pending !== 0n || due !== 0n || locked !== 0n
    )
  ) {
    kickBackgroundWork()
  }
  return { status: 200, body: portfolioView(portfolio) }
})
