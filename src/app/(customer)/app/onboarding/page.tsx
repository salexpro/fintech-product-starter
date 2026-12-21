import { redirect } from 'next/navigation'

import { Typography } from '@acme/ui'
import { ApplyingFor } from '~components/onboarding/ApplyingFor'
import { OnboardingFlow } from '~components/onboarding/OnboardingFlow'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { onboardingViewOf } from '~server/onboarding/view'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Verify your identity',
  path: '/app/onboarding',
  noIndex: true,
})

export default async function OnboardingPage() {
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  const { user } = access.session
  const customer = await getPageCustomer(user.id)
  // A business is verified on a page of its own
  if (customer?.kind === 'business') redirect('/app/business')
  const view = customer ? await onboardingViewOf(getDb(), customer) : null
  const flow = view && <OnboardingFlow name={user.name} initial={view} />

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Verify your identity
        </Typography>
        <Typography tone="muted">
          Money can move once we know who you are. It takes a few questions and
          a short check.
        </Typography>
      </div>

      {view ? (
        view.status === 'not_started' ? (
          <ApplyingFor>{flow}</ApplyingFor>
        ) : (
          flow
        )
      ) : (
        <NoCustomerAccount description="Identity checks are for customers." />
      )}
    </div>
  )
}
