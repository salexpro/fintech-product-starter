import Link from 'next/link'
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react'

import { Button } from '@acme/ui'
import { PageHeader } from '~components/app/PageHeader'
import { TransferList } from '~components/transfers/TransferList'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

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
      {customer ? <TransferList /> : <NoCustomerAccount />}
    </div>
  )
}
