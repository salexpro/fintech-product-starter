import { HydrationBoundary } from '@tanstack/react-query'
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react'

import { Button } from '@acme/ui'
import { GET as readTransfers } from '~app/api/v1/transfers/route'
import { AppLink as Link } from '~components/app/AppLink'
import { PageHeader } from '~components/app/PageHeader'
import { TRANSFERS_PER_PAGE } from '~components/transfers/list-size'
import { TransferList } from '~components/transfers/TransferList'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks, firstPage } from '~server/pages/ask'
import { getPageCustomer } from '~server/pages/customer'
import { seededState } from '~server/pages/seed'

export const metadata = getMeta({
  title: 'Transfers',
  path: '/app/transfers',
  noIndex: true,
})

export default async function TransfersPage() {
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  const customer = await getPageCustomer(access.session.user.id)
  const state = await seededState([
    customer &&
      asks(
        readTransfers,
        '/api/v1/transfers',
        { params: { query: { limit: TRANSFERS_PER_PAGE } } },
        firstPage(['transfers', 'list'])
      ),
  ])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Transfers"
        actions={
          customer && (
            <div className="flex gap-2">
              <Button asChild>
                <Link href="/app/deposit">
                  <ArrowDownToLine aria-hidden />
                  Deposit
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/app/withdraw">
                  <ArrowUpFromLine aria-hidden />
                  Withdraw
                </Link>
              </Button>
            </div>
          )
        }
      />
      {customer ? (
        <HydrationBoundary state={state}>
          <TransferList />
        </HydrationBoundary>
      ) : (
        <NoCustomerAccount />
      )}
    </div>
  )
}
