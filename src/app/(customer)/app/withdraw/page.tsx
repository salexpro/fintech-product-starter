import { HydrationBoundary } from '@tanstack/react-query'
import { headers } from 'next/headers'

import { Card } from '@acme/ui'
import { LATEST } from '~components/activity/latest'
import { Columns } from '~components/app/Columns'
import { GateNotice } from '~components/app/GateNotice'
import { NextSteps } from '~components/app/NextSteps'
import { PageHeader } from '~components/app/PageHeader'
import { LimitsCard } from '~components/limits/LimitsCard'
import { DestinationsCard } from '~components/transfers/DestinationsCard'
import { LatestTransfers } from '~components/transfers/LatestTransfers'
import {
  DemoMoneyNote,
  NoCustomerAccount,
} from '~components/transfers/TransferPageParts'
import { WithdrawForm } from '~components/transfers/WithdrawForm'
import {
  DEMO_DESTINATION_LABELS,
  DEMO_MAX_WITHDRAWAL,
  DEMO_RECIPIENT_NAMES,
} from '~domain/demo/limits'
import { formatMoney } from '~domain/money/format'
import { withinWords } from '~domain/transfers/arrival'
import { TRANSFER_LIMITS } from '~domain/transfers/limits'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { demoMode } from '~server/demo/mode'
import { capabilitiesOf } from '~server/eligibility'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { formState } from '~server/pages/forms'
import { usualSeconds } from '~server/transfers/arrival'

export const metadata = getMeta({
  title: 'Withdraw',
  path: '/app/withdraw',
  noIndex: true,
})

const BACK = { href: '/app/transfers', label: 'Transfers' }

/** When the money is there, for each of the two ways it can go. */
function arrivalNote(): string | undefined {
  const [bank, chain] = [usualSeconds('bank'), usualSeconds('chain')]
  if (bank === null || chain === null) return undefined
  const [toBank, toAddress] = [withinWords(bank), withinWords(chain)]
  return toBank === toAddress
    ? `It is there ${toBank}.`
    : `At a bank ${toBank}, at an address ${toAddress}.`
}

export default async function WithdrawPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const customer = await getPageCustomer(access.session.user.id)
  if (!customer) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader back={BACK} title="Withdraw" />
        <NoCustomerAccount />
      </div>
    )
  }
  const [state, may] = await Promise.all([
    formState(getDb(), customer.id, {
      latest: LATEST,
      limits: { headers: await headers() },
    }),
    capabilitiesOf(getDb(), access.session),
  ])
  const demo = demoMode()
  const limits = TRANSFER_LIMITS.withdrawal
  const most = demo
    ? DEMO_MAX_WITHDRAWAL
    : { USD: limits.USD.max, ACUSD: limits.ACUSD.max }

  return (
    <HydrationBoundary state={state}>
      <div className="flex flex-col gap-6">
        <PageHeader back={BACK} title="Withdraw" />
        <Columns
          aside={
            <>
              <NextSteps
                steps={[
                  {
                    title: 'You confirm it with a code',
                    description: 'One code is good for one withdrawal.',
                  },
                  {
                    title: 'We check it',
                    description: 'The amount is set aside in your balance.',
                  },
                  { title: 'The money is sent', description: arrivalNote() },
                ]}
                facts={[
                  {
                    label: 'Largest to a bank',
                    value: formatMoney(most.USD, 'USD'),
                  },
                  {
                    label: 'Largest to an address',
                    value: formatMoney(most.ACUSD, 'ACUSD'),
                  },
                  { label: 'Fee', value: 'None' },
                ]}
              />
              <LimitsCard kind="withdrawal" />
              <LatestTransfers />
            </>
          }
        >
          <GateNotice capability={may.withdraw} kind={customer.kind} />
          <Card padding="none" className="gap-6 p-5 sm:p-6">
            <WithdrawForm />
            <DemoMoneyNote sendsToAddresses />
          </Card>
          {/* The demo's people are shared: a name is chosen, not typed */}
          <DestinationsCard
            labelChoices={demo ? DEMO_DESTINATION_LABELS : null}
            recipientChoices={demo ? DEMO_RECIPIENT_NAMES : null}
          />
        </Columns>
      </div>
    </HydrationBoundary>
  )
}
