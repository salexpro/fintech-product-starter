import { formatDecimal } from '~domain/money/decimal'
import { requireCustomer } from '~server/customers'
import { listBalancesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { customerBalances } from '~server/ledger/balances'

export const GET = defineRoute(listBalancesContract)(async ({
  db,
  session,
}) => {
  const customer = await requireCustomer(db, session)
  const balances = await customerBalances(db, customer.id)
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
