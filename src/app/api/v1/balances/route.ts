import { formatDecimal } from '~domain/money/decimal'
import { requireCustomer } from '~server/customers'
import { listBalancesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { customerBalances } from '~server/ledger/balances'
import { kickBackgroundWork } from '~server/work'

export const GET = defineRoute(listBalancesContract)(async ({
  db,
  session,
}) => {
  const customer = await requireCustomer(db, session)
  const balances = await customerBalances(db, customer.id)
  // A customer who is watching money that is on its way, or set aside
  // for a request, keeps it moving (ADR 0007). The overview asks again
  // while that lasts, and on a quiet deployment its asking is what
  // settles the deposit.
  if (balances.some(({ pending, locked }) => pending !== 0n || locked !== 0n)) {
    kickBackgroundWork()
  }
  return {
    status: 200,
    body: {
      // bigint minor units to the decimal strings the API sends
      balances: balances.map(({ asset, available, pending, locked }) => ({
        asset,
        available: formatDecimal(available, asset.scale),
        pending: formatDecimal(pending, asset.scale),
        locked: formatDecimal(locked, asset.scale),
      })),
    },
  }
})
