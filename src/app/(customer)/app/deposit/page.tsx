import { HydrationBoundary } from '@tanstack/react-query'
import { headers } from 'next/headers'

import { Card } from '@acme/ui'
import { LATEST } from '~components/activity/latest'
import { Columns } from '~components/app/Columns'
import { GateNotice } from '~components/app/GateNotice'
import { NextSteps } from '~components/app/NextSteps'
import { PageHeader } from '~components/app/PageHeader'
import { LimitsCard } from '~components/limits/LimitsCard'
import { DepositForm } from '~components/transfers/DepositForm'
import { LatestTransfers } from '~components/transfers/LatestTransfers'
import {
  DemoMoneyNote,
  NoCustomerAccount,
} from '~components/transfers/TransferPageParts'
import { DEMO_MAX_DEPOSIT } from '~domain/demo/limits'
import { formatMoney } from '~domain/money/format'
import { withinWords } from '~domain/transfers/arrival'
import { TRANSFER_LIMITS } from '~domain/transfers/limits'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { demoMode } from '~server/demo/mode'
import { capabilitiesOf } from '~server/eligibility'
import { getRouteRuntime } from '~server/http/runtime'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { formState } from '~server/pages/forms'
import { usualSeconds } from '~server/transfers/arrival'

export const metadata = getMeta({
  title: 'Deposit',
  path: '/app/deposit',
  noIndex: true,
})

const BACK = { href: '/app/transfers', label: 'Transfers' }

/** What the money is good for once it is there. */
function arrivedNote(): string {
  const days = getRouteRuntime().depositHoldDays
  return days === 0
    ? 'You can spend it from then on.'
    : `You can trade and convert it from then on. It can leave ${days === 1 ? 'a day' : `${days} days`} later.`
}

export default async function DepositPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const customer = await getPageCustomer(access.session.user.id)
  if (!customer) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader back={BACK} title="Deposit" />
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
  const { min, max } = TRANSFER_LIMITS.deposit.USD
  const seconds = usualSeconds('bank')

  return (
    <HydrationBoundary state={state}>
      <div className="flex flex-col gap-6">
        <PageHeader back={BACK} title="Deposit" />
        <Columns
          aside={
            <>
              <NextSteps
                steps={[
                  {
                    title: 'We ask your bank for the money',
                    description: 'It shows as on its way until it arrives.',
                  },
                  {
                    title: `It arrives${seconds === null ? '' : ` ${withinWords(seconds)}`}`,
                    description: arrivedNote(),
                  },
                ]}
                facts={[
                  { label: 'Smallest', value: formatMoney(min, 'USD') },
                  {
                    label: 'Largest',
                    value: formatMoney(
                      demoMode() ? DEMO_MAX_DEPOSIT : max,
                      'USD'
                    ),
                  },
                  { label: 'Fee', value: 'None' },
                ]}
              />
              <LimitsCard kind="deposit" />
              <LatestTransfers />
            </>
          }
        >
          <GateNotice capability={may.deposit} kind={customer.kind} />
          <Card padding="none" className="gap-6 p-5 sm:p-6">
            <DepositForm />
            <DemoMoneyNote />
          </Card>
        </Columns>
      </div>
    </HydrationBoundary>
  )
}
