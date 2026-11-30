import { Card } from '@acme/ui'
import { DepositForm } from '~components/transfers/DepositForm'
import {
  DemoMoneyNote,
  NoCustomerAccount,
  TransferPageHeader,
} from '~components/transfers/TransferPageParts'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Deposit',
  path: '/app/deposit',
  noIndex: true,
})

export default async function DepositPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const customer = await getPageCustomer(access.session.user.id)

  return (
    <div className="flex max-w-xl flex-col gap-8">
      <TransferPageHeader
        title="Deposit"
        description="Bring dollars in from a linked bank account. The amount shows as pending until your bank has sent it, and you can spend it once it has arrived."
      />
      {customer ? (
        <Card className="flex flex-col gap-6">
          <DepositForm />
          <DemoMoneyNote />
        </Card>
      ) : (
        <NoCustomerAccount />
      )}
    </div>
  )
}
