import { Card } from '@acme/ui'
import {
  DemoMoneyNote,
  NoCustomerAccount,
  TransferPageHeader,
} from '~components/transfers/TransferPageParts'
import { WithdrawForm } from '~components/transfers/WithdrawForm'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Withdraw',
  path: '/app/withdraw',
  noIndex: true,
})

export default async function WithdrawPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const customer = await getPageCustomer(access.session.user.id)

  return (
    <div className="flex max-w-xl flex-col gap-8">
      <TransferPageHeader
        title="Withdraw"
        description="Send dollars to a linked bank account. The amount is set aside from your balance at once, and we ask for a code from your authenticator app first."
      />
      {customer ? (
        <Card className="flex flex-col gap-6">
          <WithdrawForm />
          <DemoMoneyNote />
        </Card>
      ) : (
        <NoCustomerAccount />
      )}
    </div>
  )
}
