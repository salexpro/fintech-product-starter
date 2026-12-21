import { Card } from '@acme/ui'
import { DestinationsCard } from '~components/transfers/DestinationsCard'
import {
  DEMO_DESTINATION_LABELS,
  DEMO_RECIPIENT_NAMES,
} from '~domain/demo/limits'
import {
  DemoMoneyNote,
  NoCustomerAccount,
  TransferPageHeader,
} from '~components/transfers/TransferPageParts'
import { WithdrawForm } from '~components/transfers/WithdrawForm'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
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
        description="Send dollars to a linked bank account, or ACUSD to an address on your list. The amount is set aside from your balance at once, and we ask for a code from your authenticator app first."
      />
      {customer ? (
        <>
          <Card className="flex flex-col gap-6">
            <WithdrawForm />
            <DemoMoneyNote sendsToAddresses />
          </Card>
          {/* The demo's people are shared: a name is chosen, not typed */}
          <DestinationsCard
            labelChoices={demoMode() ? DEMO_DESTINATION_LABELS : null}
            recipientChoices={demoMode() ? DEMO_RECIPIENT_NAMES : null}
          />
        </>
      ) : (
        <NoCustomerAccount />
      )}
    </div>
  )
}
